// Builds the envelope kit (src/remote/envelope-kit.ts) into one file a server can carry: the engine's own text
// that a worker signs and its own check of the signature, with nothing that signs. The schema library is left
// outside the file and must be the one this package names.
//   npx tsx scripts/build-envelope-kit.mts <file to write>
// The same source and the same builder give the same bytes; test/remote-envelope-kit.test.ts holds the hash.
// (The settings are those of build-approval-kit.mts, written out here so that neither kit's bytes move with the other's.)
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

export async function buildEnvelopeKit(outfile: string): Promise<void> {
  await build({
    entryPoints: [fileURLToPath(new URL("../src/remote/envelope-kit.ts", import.meta.url))],
    absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    external: ["zod"],
    legalComments: "none",
    charset: "utf8",
    logLevel: "silent",
    outfile,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outfile = process.argv[2];
  if (!outfile) throw new Error("say which file to write");
  await buildEnvelopeKit(outfile);
}
