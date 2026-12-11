/** Exports the OpenUI component schema of the campaign plan page, for its server-side prompt and validation. Run with `node --import tsx`. */

import { writeFileSync } from "node:fs";
import { planLibrary } from "../lib/plan-library.tsx";

const target = new URL("../lib/server/plan-library.spec.json", import.meta.url);
writeFileSync(target, JSON.stringify(planLibrary.toSpec()) + "\n");
