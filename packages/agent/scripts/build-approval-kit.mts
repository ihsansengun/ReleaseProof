// Builds the approval kit (src/remote/approval-kit.ts) into one file a control plane can carry: the engine's own
// rules for what an approver is asked and shown, with nothing that carries a check out. The schema library is left
// outside the file and must be the one this package names.
//   npx tsx scripts/build-approval-kit.mts <file to write>
// The same source and the same builder give the same bytes; test/remote-approval-kit.test.ts holds the hash.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

export async function buildApprovalKit(outfile: string): Promise<void> {
  await build({
    entryPoints: [fileURLToPath(new URL("../src/remote/approval-kit.ts", import.meta.url))],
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
  await buildApprovalKit(outfile);
}
