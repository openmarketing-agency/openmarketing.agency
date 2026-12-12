/** Exports the OpenUI schema of the blocks a team-lead message can carry, for the agent's prompt and validation. Run with `node --import tsx`. */

import { writeFileSync } from "node:fs";
import { chatLibrary } from "../lib/chat-library.tsx";

const target = new URL("../lib/server/chat-library.spec.json", import.meta.url);
writeFileSync(target, JSON.stringify(chatLibrary.toSpec()) + "\n");
