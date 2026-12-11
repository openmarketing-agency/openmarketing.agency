/** Checks the local Hermes protocol, configuration, and authorization of run handles with simulated gateway responses. */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { AgentChatError, agentStatus, answerAgentPrompt, getAgentActivityCounts, getAgentRun, getAgentRunProgress, startAgentRun, steerAgentRun, streamAgentRunActivity } from "../lib/server/agent-chat";
import { chatInstructions } from "../lib/server/chat-instructions";

const key = "fixture-agent-key";
const account = "fixture-owner";
const message = {
  sessionId: "a6995b9b-29a0-4cad-9aaa-a94329510a35",
  turnId: "49f82a24-1c1d-48af-b078-160652afbb87",
  message: "Review the workspace",
};

function useGateway(t: TestContext, overrides: Record<string, string | undefined> = {}) {
  const environment = {
    OMA_AGENT_URL: "http://vm:8642/p/seo__orchestrator/v1/",
    OMA_AGENT_API_KEY: key,
    OMA_AGENT_API_KEY_FILE: undefined,
    ...overrides,
  };
  const previous: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(environment)) {
    previous[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

test("starts and polls a scoped run, submits its clarification, and redacts the gateway key", async (t) => {
  useGateway(t);
  const runId = "run_test";
  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.ok(url.startsWith("http://vm:8642/p/seo__orchestrator/v1/"));
    const headers = new Headers(options.headers);
    assert.equal(headers.get("authorization"), `Bearer ${key}`);
    assert.equal(options.redirect, "error");
    if (url.endsWith("/models")) return Response.json({ data: [] });
    if (url.endsWith("/runs")) {
      assert.equal(headers.get("idempotency-key"), message.turnId);
      assert.equal(headers.get("x-oma-console-run"), "1");
      // Each chat turn carries the Console's reading rules; the agent adds them to its prompt.
      assert.deepEqual(JSON.parse(String(options.body)), {
        session_id: message.sessionId, input: message.message, instructions: chatInstructions,
      });
      return Response.json({ run_id: runId }, { status: 202 });
    }
    assert.equal(headers.get("x-oma-console-run"), null);
    if (url.endsWith("/clarify")) {
      assert.deepEqual(JSON.parse(String(options.body)), {
        request_id: "ask-1", execution_generation: 2, answer: "SEO",
      });
      return new Response(null, { status: 204 });
    }
    return Response.json(requests.mock.callCount() === 2 ? {
      status: "running", output: null, pending_controls: [{
        kind: "clarify", prompt_id: "ask-1", execution_generation: 2, question: "What are we working on?",
        choices: ["SEO"], multi_select: false,
      }],
    } : { status: "completed", output: `Done. ${key}` });
  });
  assert.deepEqual(await agentStatus(), { ready: true });
  const { handle } = await startAgentRun(account, message);
  const unavailable = (error: unknown) => error instanceof AgentChatError && error.status === 404;
  await assert.rejects(getAgentRun("another-user", handle), unavailable);
  await assert.rejects(getAgentRun(account, handle.replace(runId, "run_other")), unavailable);
  assert.equal(requests.mock.callCount(), 2);

  const run = await getAgentRun(account, handle);
  assert.equal(run.status, "running");
  assert.ok(run.prompt?.kind === "clarify");
  assert.deepEqual(run.prompt.choices, ["SEO"]);
  await answerAgentPrompt(account, handle, { ...run.prompt, answer: "SEO" });
  assert.deepEqual(await getAgentRun(account, handle), { status: "completed", answer: "Done. [redacted]" });
});

test("steers the current default-profile run and reports unconsumed guidance safely", async (t) => {
  useGateway(t);
  const url = "http://vm:8642/p/default/v1/runs";
  let response = Response.json({ run_id: "run_guidance", accepted: true });
  const requests = t.mock.method(globalThis, "fetch", async (target: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get("Authorization"), "Bearer " + key);
    if (target === url) return Response.json({ run_id: "run_guidance" }, { status: 202 });
    if (target === url + "/run_guidance/steer") {
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(String(options.body)), { input: "Focus on the draft" });
      return response;
    }
    assert.equal(target, url + "/run_guidance");
    return Response.json({ status: "completed", output: "Done", pending_steer: "Late note " + key });
  });

  const { handle } = await startAgentRun(account, message, "default");
  await assert.rejects(steerAgentRun("another-user", handle, { message: "Focus on the draft" }),
    (error: unknown) => error instanceof AgentChatError && error.status === 404);
  await assert.rejects(steerAgentRun(account, handle, { message: " " }),
    (error: unknown) => error instanceof AgentChatError && error.status === 422);
  assert.equal(requests.mock.callCount(), 1);
  await steerAgentRun(account, handle, { message: " Focus on the draft " });

  response = Response.json({ error: { code: "run_not_accepting_steer" } }, { status: 409 });
  await assert.rejects(steerAgentRun(account, handle, { message: "Focus on the draft" }),
    (error: unknown) => error instanceof AgentChatError && error.status === 409 && error.message.includes("composer"));
  response = Response.json({ run_id: "run_other", accepted: true });
  await assert.rejects(steerAgentRun(account, handle, { message: "Focus on the draft" }),
    (error: unknown) => error instanceof AgentChatError && error.status === 502);
  assert.deepEqual(await getAgentRun(account, handle, "default"),
    { status: "completed", answer: "Done", pendingSteer: "Late note [redacted]" });
  assert.equal(requests.mock.calls.filter(({ arguments: [target] }) => target === url).length, 1);
});

test("appends the saved campaign ID to every turn sent to the default profile", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "oma-campaign-chat-"));
  const socket = join(directory, "workspace.sock");
  useGateway(t, { OMA_WORKSPACE_SOCKET: socket });
  const campaignId = "social-community";
  const server = createServer((request, response) => {
    assert.equal(request.url, "/workspace");
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      skipped: 0, brands: [], playbooks: [], agents: [],
      campaigns: [{
        id: campaignId, name: "Social & Community", description: "", playbookId: "",
        version: "", orchestrator: "", agentIds: [], goals: [], plans: [], board: "",
      }],
    }));
  });
  t.after(async () => {
    if (server.listening) {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    rmSync(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));

  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer " + key);
    if (url.endsWith("/steer")) {
      assert.equal(url, "http://vm:8642/p/default/v1/runs/run_campaign/steer");
      assert.deepEqual(JSON.parse(String(options.body)),
        { input: "Focus on replies\n\nCampaign ID: " + campaignId });
      return Response.json({ run_id: "run_campaign", accepted: true });
    }
    assert.equal(url, "http://vm:8642/p/default/v1/runs");
    return Response.json({ run_id: "run_campaign" }, { status: 202 });
  });
  const followUp = {
    ...message, turnId: "c7198822-7690-4c2e-9b20-22027d530bfa", message: "What’s next?",
  };
  let campaignHandle = "";
  for (const turn of [message, followUp]) {
    const { handle } = await startAgentRun(account, { ...turn, campaignId });
    assert.match(handle, /^run_campaign\./);
    campaignHandle = handle;
  }
  assert.equal(requests.mock.callCount(), 2);
  requests.mock.calls.forEach(({ arguments: [, options] }, index) => {
    assert.ok(options);
    const turn = [message, followUp][index];
    assert.equal(new Headers(options.headers).get("idempotency-key"), turn.turnId);
    assert.deepEqual(JSON.parse(String(options.body)), {
      session_id: turn.sessionId, input: turn.message + "\n\nCampaign ID: " + campaignId, instructions: chatInstructions,
    });
  });
  await assert.rejects(startAgentRun(account, { ...message, campaignId: "missing" }),
    (error: unknown) => error instanceof AgentChatError && error.status === 404);
  await assert.rejects(startAgentRun(account, { ...message, campaignId: "../invalid" }),
    (error: unknown) => error instanceof AgentChatError && error.status === 422);
  assert.equal(requests.mock.callCount(), 2);
  await steerAgentRun(account, campaignHandle, { message: "Focus on replies", campaignId });
  assert.equal(requests.mock.callCount(), 3);
});

test("uses the private key file for the bundled gateway and reports unreachable gateways", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "oma-agent-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "gateway.key");
  writeFileSync(file, key, { mode: 0o600 });
  useGateway(t, { OMA_AGENT_URL: "http://vm:8642", OMA_AGENT_API_KEY: undefined, OMA_AGENT_API_KEY_FILE: file });
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "http://vm:8642/v1/models");
    assert.equal(new Headers(options.headers).get("authorization"), `Bearer ${key}`);
    throw new TypeError("unreachable");
  });
  assert.deepEqual(await agentStatus(), {
    ready: false, message: "Couldn’t reach oma-agent. Check that it’s running and reachable from OMA.",
  });
});

test("projects authorized run progress with sanitized public replies and reported usage", async (t) => {
  useGateway(t);
  const runEndpoint = "http://vm:8642/p/seo__orchestrator/v1/runs";
  let payload: object = { status: "queued" };
  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer " + key);
    if (url === runEndpoint) return Response.json({ run_id: "run_progress" }, { status: 202 });
    assert.equal(url, runEndpoint + "/run_progress");
    return Response.json(payload);
  });
  const { handle } = await startAgentRun(account, message);
  await assert.rejects(getAgentRunProgress("different-user", handle), (error: unknown) =>
    error instanceof AgentChatError && error.status === 404);
  assert.equal(requests.mock.callCount(), 1);
  assert.deepEqual(await getAgentRunProgress(account, handle), { status: "queued" });

  payload = { status: "running", tool: "web_search", progress_at: 1700000000, output: key };
  assert.deepEqual(await getAgentRunProgress(account, handle), {
    status: "running", tool: "web_search", updatedAt: "2023-11-14T22:13:20.000Z",
  });
  payload = { status: "running", tool: key };
  assert.deepEqual(await getAgentRunProgress(account, handle), { status: "running" });
  payload = { status: "running", pending_controls: [{ kind: "clarify", question: "private prompt" }] };
  assert.deepEqual(await getAgentRunProgress(account, handle), { status: "waiting_for_answer" });
  payload = { status: "running", pending_controls: [{ kind: "clarify" }, { kind: "approval", command: "private command" }] };
  assert.deepEqual(await getAgentRunProgress(account, handle), { status: "waiting_for_approval" });

  for (const status of ["waiting_for_approval", "stopping", "cancelled", "unknown"]) {
    payload = { status, output: "OpenRouter HTTP 401", progress_at: null };
    assert.deepEqual(await getAgentRunProgress(account, handle), { status });
  }

  // The installed gateway may provide the reason only in output, or as a structured error on other versions.
  payload = { status: "failed", output: "OpenRouter HTTP 401. Credential: " + key, usage: { output_tokens: 0 } };
  assert.deepEqual(await getAgentRunProgress(account, handle), {
    status: "failed", failureReason: "The model provider rejected authentication. Check the provider API key in Settings.",
    outputTokens: 0,
  });
  payload = { status: "failed", error: { code: 429, message: "Private provider details " + key } };
  assert.deepEqual(await getAgentRunProgress(account, handle), {
    status: "failed", failureReason: "The model provider rate-limited the request. Wait a moment and retry setup.",
  });
  payload = { status: "failed", turn_exit_reason: "max_iterations_reached(8/8)" };
  assert.deepEqual(await getAgentRunProgress(account, handle), {
    status: "failed", failureReason: "oma-agent reached its iteration limit before setup finished.",
  });
  payload = { status: "failed", error: { message: "Private details " + key }, output: "private output" };
  assert.deepEqual(await getAgentRunProgress(account, handle), {
    status: "failed", failureReason: "oma-agent did not report a recognizable cause. Check the oma-agent logs for details.",
  });
  payload = {
    status: "completed", output: "Setup ready. " + key, reasoning: "private analysis",
    usage: { input_tokens: 200, output_tokens: 42, reasoning_tokens: 12, cost_usd: 0.01 },
  };
  assert.deepEqual(await getAgentRunProgress(account, handle), {
    status: "completed", message: "Setup ready. [redacted]", outputTokens: 42, reasoningTokens: 12,
  });

  payload = { status: "completed", usage: { completion_tokens: 20, reasoning_tokens: -1 } };
  assert.deepEqual(await getAgentRunProgress(account, handle), { status: "completed", outputTokens: 20 });

});

test("chat reports progress from the same scoped poll as its prompt and final answer", async (t) => {
  useGateway(t);
  const endpoint = "http://vm:8642/p/default/v1/runs";
  let payload: object = { status: "queued" };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url === endpoint) return Response.json({ run_id: "run_chat_progress" }, { status: 202 });
    assert.equal(url, endpoint + "/run_chat_progress");
    return Response.json(payload);
  });
  const { handle } = await startAgentRun(account, message, "default");
  const read = () => getAgentRun(account, handle, "default");
  assert.deepEqual(await read(), { status: "running", phase: "queued" });

  payload = { status: "running", tool: "web_search", progress_at: 1700000000, reasoning: "private reasoning" };
  assert.deepEqual(await read(), {
    status: "running", phase: "running", tool: "web_search", updatedAt: "2023-11-14T22:13:20.000Z",
  });
  payload = { status: "started", tool: key, progress_at: null };
  assert.deepEqual(await read(), { status: "running", phase: "running" });

  payload = { status: "running", pending_controls: [{
    kind: "clarify", prompt_id: "ask-1", execution_generation: 2, question: "Which site?", choices: [], multi_select: false,
  }] };
  assert.deepEqual(await read(), { status: "running", phase: "waiting_for_answer", prompt: {
    id: "ask-1", generation: 2, kind: "clarify", question: "Which site?", choices: [], multiSelect: false,
  } });
  payload = { status: "waiting_for_approval", tool: "terminal", pending_controls: [{
    kind: "approval", prompt_id: "approve-1", execution_generation: 2, command: "echo ok", description: "Confirm action",
  }] };
  assert.deepEqual(await read(), { status: "running", phase: "waiting_for_approval", prompt: {
    id: "approve-1", generation: 2, kind: "approval", command: "echo ok", description: "Confirm action",
  } });
  payload = { status: "stopping", tool: "terminal" };
  assert.deepEqual(await read(), { status: "running", phase: "stopping" });
  payload = { status: "failed", output: `OpenRouter HTTP 401: API key expired. Private detail: ${key}` };
  assert.deepEqual(await read(), {
    status: "failed", failureReason: "The model provider’s API key has expired. Replace it in Settings, then try again.",
  });
  payload = { status: "failed", error: { code: 429, message: `Private detail: ${key}` } };
  assert.deepEqual(await read(), {
    status: "failed", failureReason: "The model provider rate-limited the request. Wait a moment, then send your message again.",
  });
  payload = { status: "completed", output: "Final reply" };
  assert.deepEqual(await read(), { status: "completed", answer: "Final reply" });
});

test("streams only public assistant text for the owner and redacts a credential split across deltas", async (t) => {
  useGateway(t);
  const runEndpoint = "http://vm:8642/p/seo__orchestrator/v1/runs";
  const request = new AbortController();
  const events = [
    { event: "reasoning.available", text: "internal thinking" },
    { event: "tool.started", tool: "terminal", preview: "sensitive command" },
    { event: "approval.request", description: "private approval" },
    { seq: 3, event: "message.interim", text: "Checking the website. " + key },
    { event: "message.delta", delta: "The setup is almost complete. " + key.slice(0, 7) },
    { event: "message.delta", delta: key.slice(7) + ". I have created the initial campaign records." },
    { event: "run.completed", output: "The workspace is ready." },
  ];
  const text = events.map((event) => "data: " + JSON.stringify(event) + "\r\n\r\n").join("");
  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    assert.equal(headers.get("authorization"), "Bearer " + key);
    if (url === runEndpoint) return Response.json({ run_id: "run_progress" }, { status: 202 });
    assert.equal(url, runEndpoint + "/run_progress/events");
    assert.equal(headers.get("accept"), "text/event-stream");
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < text.length; index += 17) {
          controller.enqueue(encoder.encode(text.slice(index, index + 17)));
        }
        controller.close();
      },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  });

  const { handle } = await startAgentRun(account, message);
  await assert.rejects(streamAgentRunActivity("different-user", handle, request.signal),
    (error: unknown) => error instanceof AgentChatError && error.status === 404);
  assert.equal(requests.mock.callCount(), 1);
  const stream = await streamAgentRunActivity(account, handle, request.signal);
  const rendered = await new Response(stream).text();
  assert.match(rendered, /Checking the website\. \[redacted\]/);
  assert.match(rendered, /"seq":3/);
  assert.match(rendered, /The setup is almost complete\. \[redacted\]/);
  assert.match(rendered, /The workspace is ready/);
  assert.doesNotMatch(rendered, /fixture|internal thinking|sensitive command|private approval|run_progress/);
});

test("chat projects public subagent lifecycle and complete reply text without tool payloads", async () => {
  const { projectActivityEvents } = await import("../lib/server/agent-activity-events");
  const events = [
    { seq: 4, event: "subagent.start", subagent_id: "child-one", goal: "Check docs" },
    { seq: 5, event: "tool.started", args: { secret: "invisible" } },
    { seq: 6, event: "subagent.complete", subagent_id: "child-one", status: "error", result: "invisible" },
    { seq: 7, event: "run.completed", output: "A".repeat(600) + "\nSecond line" },
  ];
  const source = new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")).body!;
  const result = await new Response(projectActivityEvents(source, key, "chat")).text();
  const updates = result.split("\n").filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)));
  assert.deepEqual(updates.slice(0, 2), [
    { phase: "delegation", seq: 4, child: { id: "child-one", status: "started", label: "Check docs" } },
    { phase: "delegation", seq: 6, child: { id: "child-one", status: "failed" } },
  ]);
  assert.equal(updates[2]?.message, events[3].output);
  assert.doesNotMatch(result, /invisible/);
});

test("chat shows tool status and a reasoning indicator without forwarding tool payloads or reasoning text", async () => {
  const { projectActivityEvents } = await import("../lib/server/agent-activity-events");
  const events = [
    { seq: 1, event: "tool.started", tool: "web_search", tool_call_id: "call_fixture", preview: "private query" },
    { seq: 2, event: "reasoning.available", text: "private reasoning" },
    { seq: 3, event: "tool.completed", tool: "web_search", tool_call_id: "call_fixture", error: true, result: "private result" },
    { seq: 4, event: "tool.started", tool: key },
  ];
  const source = new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")).body!;
  const result = await new Response(projectActivityEvents(source, key, "chat")).text();
  assert.deepEqual(result.split("\n").filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))), [
    { phase: "tool", seq: 1, tool: { id: "call_fixture", name: "web_search", status: "running" } },
    { phase: "reasoning", seq: 2 },
    { phase: "tool", seq: 3, tool: { id: "call_fixture", name: "web_search", status: "failed" } },
  ]);
  assert.doesNotMatch(result, /private/);
});

test("reads aggregate activity from protected detailed health with the configured profile prefix", async (t) => {
  useGateway(t);
  let valid = true;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "http://vm:8642/p/seo__orchestrator/health/detailed");
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer " + key);
    assert.equal(options.method, "GET");
    assert.equal(options.cache, "no-store");
    return Response.json(valid ? {
      active_agents: 1, api_server: { active_runs: 2 }, platforms: { private: key },
    } : { status: "ok" });
  });
  assert.deepEqual(await getAgentActivityCounts(), { activeAgents: 1, activeRuns: 2 });
  valid = false;
  await assert.rejects(getAgentActivityCounts(), (error: unknown) =>
    error instanceof AgentChatError && error.status === 502);
});

test("uses the default profile for chat even when the configured gateway URL names a specialist", async (t) => {
  useGateway(t);
  const expected = "http://vm:8642/p/default/v1";
  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.ok(url.startsWith(expected));
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer " + key);
    if (url === expected + "/models") return Response.json({ data: [] });
    if (url === expected + "/runs") return Response.json({ run_id: "run_default" }, { status: 202 });
    if (url.endsWith("/clarify")) return new Response(null, { status: 204 });
    return Response.json({ status: "completed", output: "From the default profile." });
  });
  assert.deepEqual(await agentStatus("default"), { ready: true });
  const { handle } = await startAgentRun(account, message, "default");
  await assert.rejects(getAgentRun(account, handle), (error: unknown) => error instanceof AgentChatError && error.status === 404);
  await answerAgentPrompt(account, handle, { id: "question", generation: 0, kind: "clarify", answer: "Yes" }, "default");
  assert.deepEqual(await getAgentRun(account, handle, "default"), { status: "completed", answer: "From the default profile." });
  assert.equal(requests.mock.callCount(), 4);
});
