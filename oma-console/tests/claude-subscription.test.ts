import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClaudeSubscriptionGuide } from "../components/claude-subscription";
import { acceptsClaudeToken, keyFieldLabel } from "../components/model-picker";
import type { ModelCatalog } from "../lib/model-catalog";

const row = { signedIn: false, canSignIn: false, models: [], needsBaseUrl: false, baseUrl: "" };
const catalog: ModelCatalog = { providers: [
  { ...row, id: "anthropic", name: "Anthropic", provider: "anthropic", auth: "api_key" },
  { ...row, id: "openrouter", name: "OpenRouter", provider: "openrouter", auth: "api_key" },
] };

test("only Anthropic's key field offers a Claude subscription token", () => {
  const anthropic = { provider: "anthropic", modelId: "claude-sonnet-4-5", baseUrl: "" };
  assert.equal(keyFieldLabel(catalog, anthropic, "Provider API key"), "API key or Claude token");
  assert.equal(keyFieldLabel(catalog, { ...anthropic, provider: "openrouter" }, "Provider API key"), "Provider API key");
  // Before the catalog loads the key field keeps its plain label.
  assert.equal(keyFieldLabel(undefined, anthropic, "Model API key"), "Model API key");
  assert.equal(acceptsClaudeToken(catalog.providers[0]), true);
  assert.equal(acceptsClaudeToken(undefined), false);
});

test("the Claude guide first asks whether Claude Code is installed", () => {
  const html = renderToStaticMarkup(createElement(ClaudeSubscriptionGuide, { id: "claude" }));
  assert.match(html, /aria-label="Is Claude Code installed on your computer\?"/);
  assert.match(html, />I have Claude Code</);
  assert.match(html, />Install Claude Code</);
  // Steps appear only after the owner answers.
  assert.doesNotMatch(html, /claude setup-token|install\.sh/);
});
