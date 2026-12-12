import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
  chatFileLimit, chatFileRefusal, fileSize, isVideoFile, maxChatFileBytes, maxChatVideoBytes, splitAttachments, uploadChatFile,
  uploadChunkBytes, withAttachments,
} from "../lib/chat-attachments";

const report = { name: "Q3 report (final).pdf", type: "application/pdf", size: 1_258_291, path: "/home/oma/uploads/chat/ab12/Q3 report (final).pdf" };
const photo = { name: "shop front.jpg", type: "", size: 820, path: "/home/oma/uploads/chat/cd34/shop front.jpg" };

test("a message names each attached file's saved path for the agent, after the person's words", () => {
  assert.equal(withAttachments("  Use these for the launch post.  ", [report, photo]), [
    "Use these for the launch post.",
    "",
    "[Attached files: open each with read_file, or vision_analyze for images]",
    "- Q3 report (final).pdf (application/pdf, 1.2 MB): /home/oma/uploads/chat/ab12/Q3 report (final).pdf",
    "- shop front.jpg (file, 820 B): /home/oma/uploads/chat/cd34/shop front.jpg",
  ].join("\n"));
  assert.equal(withAttachments("Just words", []), "Just words");
  assert.match(withAttachments("", [photo]), /^\[Attached files/, "files alone make a message");
});

test("the transcript splits a sent message back into its words and file chips", () => {
  const sent = withAttachments("Use these.", [report, photo]);
  assert.deepEqual(splitAttachments(sent), { text: "Use these.", files: [
    { name: "Q3 report (final).pdf", type: "application/pdf", size: "1.2 MB" }, { name: "shop front.jpg", type: "file", size: "820 B" },
  ] });
  assert.deepEqual(splitAttachments(withAttachments("", [photo])).text, "");
  const quoted = "Someone typed [Attached files: open each with read_file, or vision_analyze for images] mid-sentence";
  assert.deepEqual(splitAttachments(quoted), { text: quoted, files: [] }, "only a block of its own is files");
  const tampered = sent + "\nnot a file line";
  assert.deepEqual(splitAttachments(tampered).files, [], "a block with anything else in it stays text");
});

test("file sizes read the way people say them", () => {
  assert.deepEqual([fileSize(820), fileSize(14_336), fileSize(1_258_291), fileSize(8 * 1024 * 1024)], ["820 B", "14 KB", "1.2 MB", "8.0 MB"]);
});

test("a video is known by its media type, or by its name when the browser gives no video type", () => {
  for (const name of ["a.mp4", "a.m4v", "Launch.MOV", "a.webm", "a.mkv", "a.avi", "a.mpeg", "a.mpg", "a.wmv", "a.flv", "a.3gp", "a.ogv"]) {
    assert.equal(isVideoFile({ name, type: "" }), true, name);
  }
  assert.equal(isVideoFile({ name: "screen recording", type: "video/quicktime" }), true);
  for (const file of [{ name: "song.mp3", type: "audio/mpeg" }, { name: "clip.mp4.txt", type: "text/plain" }, { name: "mp4", type: "" }]) {
    assert.equal(isVideoFile(file), false, file.name);
  }
});

test("the chat takes videos up to 1 GB and other files up to 100 MB, and a refused file's chip says which", () => {
  const video = { name: "launch.mov", type: "video/quicktime" };
  const deck = { name: "deck.pdf", type: "application/pdf" };
  assert.deepEqual([chatFileLimit(video), chatFileLimit(deck)], [1024 ** 3, 100 * 1024 ** 2]);
  assert.equal(chatFileRefusal({ ...video, size: maxChatVideoBytes }), undefined);
  assert.equal(chatFileRefusal({ ...video, size: maxChatVideoBytes + 1 }), "Larger than 1 GB");
  assert.equal(chatFileRefusal({ ...deck, size: maxChatFileBytes }), undefined);
  assert.equal(chatFileRefusal({ ...deck, size: maxChatFileBytes + 1 }), "Larger than 100 MB");
  assert.equal(chatFileRefusal({ name: "launch.MP4", type: "", size: maxChatFileBytes + 1 }), undefined, "a video named as one");
});

const id = "0123456789abcdef";
const part = uploadChunkBytes;
const offsetOf = (url: string) => new URL(url, "https://console.test").searchParams.get("offset");
/** The requests the mocked fetch was given, in order. */
const sent = (requests: { mock: { calls: { arguments: unknown[] }[] } }) =>
  requests.mock.calls.map(({ arguments: [url, options] }) => ({ url: String(url), options: options as RequestInit }));

/** The Console's answers while a file goes in parts, as the agent keeps it: `held` is how many bytes it has. */
function agent(file: File, held = 0) {
  return async (url: string, options: RequestInit) => {
    options.signal?.throwIfAborted();
    if (url === "/api/chat/files/uploads") return Response.json({ id, received: 0 });
    const offset = Number(offsetOf(url));
    if (offset > held) return Response.json({ error: "The upload is out of order. Attach the file again." }, { status: 409 });
    if (offset === held) held += (options.body as Blob).size;
    return Response.json(held < file.size ? { id, received: held }
      : { id, path: `/home/oma/uploads/chat/${id}/${file.name}`, name: file.name, size: file.size, type: file.type, received: held });
  };
}

/** Stands in for the clock while a part waits to go again: notes each wait, and ends it at once, or never. */
function waits(t: TestContext, { end = true } = {}) {
  const waited: number[] = [];
  t.mock.method(globalThis, "setTimeout", (callback: () => void, ms: number) => {
    waited.push(ms);
    if (end) setImmediate(callback);
    return 0;
  });
  return waited;
}

test("a file over 8 MB goes in parts of 8 MB, in order, and says how far it has got", async (t) => {
  const size = 2 * part + 5;
  const bytes = new Uint8Array(size).fill(1, 0, part).fill(2, part, 2 * part).fill(3, 2 * part);
  const file = new File([bytes], "launch.mp4", { type: "video/mp4" });
  const requests = t.mock.method(globalThis, "fetch", agent(file));
  const progress: number[] = [];
  assert.deepEqual(await uploadChatFile(file, { onProgress: (received) => progress.push(received) }),
    { id, path: `/home/oma/uploads/chat/${id}/launch.mp4`, name: "launch.mp4", size, type: "video/mp4" });
  const requested = sent(requests);
  assert.deepEqual(requested.map(({ url, options }) => [options.method, url, new Headers(options.headers).get("content-type")]), [
    ["POST", "/api/chat/files/uploads", "application/json"],
    ...[0, part, 2 * part].map((offset) => ["PUT", `/api/chat/files/uploads/${id}?offset=${offset}`, "application/octet-stream"]),
  ]);
  assert.deepEqual(JSON.parse(String(requested[0].options.body)), { name: "launch.mp4", type: "video/mp4", size });
  for (const [index, { options }] of requested.slice(1).entries()) {
    const body = Buffer.from(await (options.body as Blob).arrayBuffer());
    assert.ok(body.equals(bytes.subarray(index * part, (index + 1) * part)), `part ${index + 1} carries its own bytes`);
  }
  assert.deepEqual(progress, [0, part, 2 * part, size]);
});

test("each part starts where the agent says the file has reached, past a part it already holds", async (t) => {
  const file = new File([new Uint8Array(3 * part)], "talk.webm");
  // As when an answer was lost: the agent already holds two parts, so it answers the first part with where it is.
  const requests = t.mock.method(globalThis, "fetch", agent(file, 2 * part));
  const progress: number[] = [];
  await uploadChatFile(file, { onProgress: (received) => progress.push(received) });
  assert.deepEqual(sent(requests).slice(1).map(({ url }) => offsetOf(url)), ["0", String(2 * part)]);
  assert.deepEqual(progress, [0, 2 * part, 3 * part]);
});

test("a part goes again after a server error or a lost connection, waiting longer each time", async (t) => {
  const waited = waits(t);
  const file = new File([new Uint8Array(2 * part)], "deck.pdf", { type: "application/pdf" });
  const answer = agent(file);
  const failures = [
    () => Response.json({ error: "Couldn’t reach the agent workspace. Check that oma-agent is running." }, { status: 503 }),
    () => { throw new TypeError("Failed to fetch"); },
    // The part was cut off on its way; the agent dropped what arrived of it.
    () => Response.json({ error: "Couldn’t attach this file. Try again." }, { status: 408 }),
  ];
  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) =>
    options.method === "PUT" && failures.length ? failures.shift()!() : answer(url, options));
  assert.equal((await uploadChatFile(file)).size, 2 * part);
  assert.deepEqual(sent(requests).slice(1).map(({ url }) => offsetOf(url)), ["0", "0", "0", "0", String(part)]);
  assert.deepEqual(waited, [500, 1000, 2000]);
});

test("a part goes again at most three times, and a refusal or a full disk never, before the upload stops with the Console's words", async (t) => {
  const waited = waits(t);
  const file = new File([new Uint8Array(part + 1)], "deck.pdf");
  const answer = agent(file);
  const refuse = (status: number, error: string) => t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) =>
    options.method === "PUT" ? Response.json({ error }, { status }) : answer(url, options));
  const unreachable = refuse(503, "Couldn’t reach the agent workspace. Check that oma-agent is running.");
  await assert.rejects(uploadChatFile(file), { message: "Couldn’t reach the agent workspace. Check that oma-agent is running." });
  assert.equal(unreachable.mock.callCount(), 1 + 4);
  assert.deepEqual(waited, [500, 1000, 2000]);
  unreachable.mock.restore();

  const gone = refuse(404, "This upload is no longer available. Attach the file again.");
  await assert.rejects(uploadChatFile(file), { message: "This upload is no longer available. Attach the file again." });
  assert.equal(gone.mock.callCount(), 2);
  assert.equal(waited.length, 3);
  gone.mock.restore();

  // A full disk doesn't pass in a moment, so it isn't tried again either.
  const full = refuse(507, "There isn't enough disk space in the agent workspace for this file.");
  await assert.rejects(uploadChatFile(file), { message: "There isn't enough disk space in the agent workspace for this file." });
  assert.equal(full.mock.callCount(), 2);
  assert.equal(waited.length, 3);
});

test("a big file that can't start says why in plain words, and sends no part", async (t) => {
  const file = new File([new Uint8Array(part + 1)], "launch.mp4", { type: "video/mp4" });
  const requests = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "Update oma-agent to attach files over 8 MB." }, { status: 404 }));
  await assert.rejects(uploadChatFile(file), { message: "Update oma-agent to attach files over 8 MB." });
  requests.mock.mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
  await assert.rejects(uploadChatFile(file), { message: "Couldn’t attach this file. Try again." });
  assert.deepEqual(sent(requests).map(({ url }) => url), ["/api/chat/files/uploads", "/api/chat/files/uploads"]);
});

test("calling an upload off stops it: no part goes after the one on its way", async (t) => {
  const file = new File([new Uint8Array(3 * part)], "launch.mov", { type: "video/quicktime" });
  const upload = new AbortController();
  const answer = agent(file);
  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    // The chip is removed while the second part is on its way, so that fetch fails as called off.
    if (offsetOf(url) === String(part)) upload.abort();
    return answer(url, options);
  });
  await assert.rejects(uploadChatFile(file, { signal: upload.signal }), { name: "AbortError" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent(requests).map(({ url }) => offsetOf(url)), [null, "0", String(part)]);
});

test("calling an upload off while a part waits to go again stops it at once, and one called off never starts", async (t) => {
  waits(t, { end: false });
  const file = new File([new Uint8Array(2 * part)], "launch.mov");
  const upload = new AbortController();
  const answer = agent(file);
  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (options.method !== "PUT") return answer(url, options);
    setImmediate(() => upload.abort());
    return Response.json({ error: "Couldn’t reach the agent workspace. Check that oma-agent is running." }, { status: 503 });
  });
  await assert.rejects(uploadChatFile(file, { signal: upload.signal }), { name: "AbortError" });
  assert.equal(requests.mock.callCount(), 2);
  await assert.rejects(uploadChatFile(file, { signal: upload.signal }), { name: "AbortError" });
  await assert.rejects(uploadChatFile(new File(["hi"], "notes.txt"), { signal: upload.signal }), { name: "AbortError" });
  assert.equal(requests.mock.callCount(), 2);
});

test("a file up to 8 MB still goes in one request, which an older agent takes", async (t) => {
  const requests = t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const file = (options.body as FormData).get("file") as File;
    return Response.json({ id, path: `/home/oma/uploads/chat/${id}/${file.name}`, name: file.name, size: file.size, type: file.type });
  });
  const progress: number[] = [];
  for (const file of [new File(["Q3 numbers"], "notes.txt", { type: "text/plain" }), new File([new Uint8Array(part)], "full.bin")]) {
    assert.deepEqual(await uploadChatFile(file, { onProgress: (received) => progress.push(received) }),
      { id, path: `/home/oma/uploads/chat/${id}/${file.name}`, name: file.name, size: file.size, type: file.type });
  }
  assert.deepEqual(sent(requests).map(({ url, options }) => [url, options.method]),
    [["/api/chat/files", "POST"], ["/api/chat/files", "POST"]]);
  assert.deepEqual(progress, [], "one request has no parts to count");
  const over = new File([new Uint8Array(part + 1)], "over.bin");
  requests.mock.mockImplementation(agent(over));
  await uploadChatFile(over);
  assert.deepEqual(sent(requests).slice(2).map(({ url }) => url),
    ["/api/chat/files/uploads", `/api/chat/files/uploads/${id}?offset=0`, `/api/chat/files/uploads/${id}?offset=${part}`]);
});
