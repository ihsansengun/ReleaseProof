// Writes the vectors of a check carried out after an approved journey (read-after-journey-t1-s1.json) as the engine
// now renders and judges them. It does not write over a file that is there: remove the file by hand and write it
// again, so that the change is seen in the diff.
//   npx tsx test/vectors/write-read-after-journey-vectors.mts
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { READ_VECTORS_FILE, readVectorsText } from "./read-after-journey-cases.ts";

const file = fileURLToPath(new URL(`./${READ_VECTORS_FILE}`, import.meta.url));
try {
  writeFileSync(file, readVectorsText(), { flag: "wx" });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  throw new Error(`${file} is there already: remove it by hand and write it again, so that the change is seen.`);
}
