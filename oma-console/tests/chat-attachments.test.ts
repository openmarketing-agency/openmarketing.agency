import assert from "node:assert/strict";
import { test } from "node:test";

import { fileSize, splitAttachments, withAttachments } from "../lib/chat-attachments";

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
