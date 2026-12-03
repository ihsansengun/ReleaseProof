// Writes the precondition vectors (precondition-bases-v1.json) as the engine now works them out, for a control
// plane to hold its copy of `preconditionBases` to. It does not write over a file that is there: remove the file
// by hand and write it again, so that the change is seen in the diff.
//   npx tsx test/vectors/write-precondition-vectors.mts
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { preconditionVectorsText } from "./precondition-cases.ts";

const file = fileURLToPath(new URL("./precondition-bases-v1.json", import.meta.url));
try {
  writeFileSync(file, preconditionVectorsText(), { flag: "wx" });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  throw new Error(`${file} is there already: remove it by hand and write it again, so that the change is seen.`);
}
