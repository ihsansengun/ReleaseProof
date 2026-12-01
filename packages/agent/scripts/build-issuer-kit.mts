// Builds the issuer kit (src/remote/issuer-kit.ts) into one file a control plane can carry: the engine's own texts
// that a control plane signs for a run, and the engine's own acceptance of them, with nothing that signs and
// nothing that reads a file. The schema library is left outside the file and must be the one this package names.
//   npx tsx scripts/build-issuer-kit.mts <file to write>
// The same source and the same builder give the same bytes; test/remote-issuer-kit.test.ts holds the hash.
// (The settings are those of build-approval-kit.mts, written out here so that no kit's bytes move with another's.)
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

export async function buildIssuerKit(outfile: string): Promise<void> {
  await build({
    entryPoints: [fileURLToPath(new URL("../src/remote/issuer-kit.ts", import.meta.url))],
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
  await buildIssuerKit(outfile);
}
