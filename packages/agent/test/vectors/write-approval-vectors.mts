// Writes the approval vectors as the engine now renders them. Run only with a new template or safeguard version:
// the test that holds the file to the engine fails otherwise, and is meant to.
//   npx tsx test/vectors/write-approval-vectors.mts
import { writeFileSync } from "node:fs";
import { approvalVectorsText } from "./approval-cases.ts";

writeFileSync(new URL("./approval-v1.json", import.meta.url), approvalVectorsText());
