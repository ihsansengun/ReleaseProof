// Writes the precondition vectors as the engine now works them out, for a control plane to hold its copies of
// `preconditionBases` (precondition-bases-v1.json) and of `preconditionsSettled` (precondition-recorded-v1.json) to.
// It does not write over a file that is there: remove the file by hand and write it again, so that the change is seen
// in the diff. A file that is there is left as it is, and said so; with every file there, nothing is written.
//   npx tsx test/vectors/write-precondition-vectors.mts
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { preconditionVectorsText, recordedVectorsText } from "./precondition-cases.ts";

const there: string[] = [];
for (const [name, text] of [["./precondition-bases-v1.json", preconditionVectorsText()], ["./precondition-recorded-v1.json", recordedVectorsText()]] as const) {
  const file = fileURLToPath(new URL(name, import.meta.url));
  try {
    writeFileSync(file, text, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    there.push(file);
  }
}
const said = `${there.join(" and ")} ${there.length === 1 ? "is" : "are"} there already, and left as ${there.length === 1 ? "it is" : "they are"}: remove by hand and write again, so that the change is seen.`;
if (there.length === 2) throw new Error(said);
if (there.length > 0) console.log(said);
