// Writes the approval vectors as the engine now renders them, for a template and safeguard version that have no
// file yet. It does not write over a file that is there: the vectors of a version are not corrected in place. A
// rule that changes is a new template or safeguard version, with a file of its own. (Before a version's file has
// been merged, cases may still be added to it: remove the file by hand and write it again, so that the removal is
// seen in the change.)
//   npx tsx test/vectors/write-approval-vectors.mts
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { approvalVectors, approvalVectorsFile, approvalVectorsText } from "./approval-cases.ts";

const { templateVersion, safeguardVersion } = approvalVectors();
const file = fileURLToPath(new URL(`./${approvalVectorsFile(templateVersion, safeguardVersion)}`, import.meta.url));
try {
  writeFileSync(file, approvalVectorsText(), { flag: "wx" });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  throw new Error(`${file} is there already. The vectors of a version are not written again: a rule that has changed needs a new template or safeguard version.`);
}
