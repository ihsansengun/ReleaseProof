// Writes the approval vectors as the engine now renders them, for a template and safeguard version that have no
// file yet. It does not write over a file that is there: the vectors of a version are not corrected in place. A
// rule that changes is a new template or safeguard version, with a file of its own.
//   npx tsx test/vectors/write-approval-vectors.mts
import { existsSync, writeFileSync } from "node:fs";
import { approvalVectors, approvalVectorsFile, approvalVectorsText } from "./approval-cases.ts";

const { templateVersion, safeguardVersion } = approvalVectors();
const file = new URL(`./${approvalVectorsFile(templateVersion, safeguardVersion)}`, import.meta.url);
if (existsSync(file) && process.env.RELEASEPROOF_VECTORS_NOT_YET_MERGED !== "1") {
  throw new Error(`${file.pathname} is there already. The vectors of a version are not written again: a rule that has changed needs a new template or safeguard version.`);
}
writeFileSync(file, approvalVectorsText());
