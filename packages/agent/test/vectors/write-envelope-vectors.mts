// Writes the envelope vectors as the engine now answers them, for an envelope version that has no file yet. It
// does not write over a file that is there: the vectors of a version are not corrected in place. A rule that
// changes is a new envelope version, with a file of its own. (Before a version's file has been merged, cases may
// still be added to it: remove the file by hand and write it again, so that the removal is seen in the change,
// and write its new hash to envelope-v1.sha256.)
//   npx tsx test/vectors/write-envelope-vectors.mts
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { envelopeVectors, envelopeVectorsFile, envelopeVectorsText } from "./envelope-cases.ts";

const file = fileURLToPath(new URL(`./${envelopeVectorsFile(envelopeVectors().envelopeVersion)}`, import.meta.url));
try {
  writeFileSync(file, envelopeVectorsText(), { flag: "wx" });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  throw new Error(`${file} is there already. The vectors of a version are not written again: a rule that has changed needs a new envelope version.`);
}
