/**
 * The key of a run, and the envelope a run signs its result in. Design:
 * docs/design/RESULT-ENVELOPE.md, "Key registration (the claim)", "Evidence"
 * and "Engine changes" (stage E2).
 *
 * USED BY A REMOTE RUN THAT IS TOLD TO SIGN ITS RESULT, and by nothing else.
 * A run that is not told to makes no key and writes what it wrote before.
 *
 * What is here:
 *   - `makeRunKey` makes an Ed25519 key pair for one run. The private half is
 *     held in this module's own closure and nowhere else: it is not returned,
 *     not written to any file, not printed, not read from a file or from the
 *     environment, and gone when the process ends. What comes out is the
 *     public half, as the one text a server registers (the 32 bytes in
 *     base64url), and a function that signs. The run's ids, snapshots and
 *     signed sets are fixed when the key is made: the key signs for that run
 *     and no other.
 *   - That function signs ONE envelope, and then never again: over the very
 *     bytes of the result it is handed, what was fixed when the key was
 *     made, and each piece of evidence that travels. It reads which evidence the result names from
 *     those same bytes, so that every reference it signs is an evidence id of
 *     the result that is signed.
 *
 * Which evidence travels is the engine's to decide, and it decides here: the
 * pictures the result names, by the rule of `filesThatMayLeave`, each only if
 * it is there now as a plain file inside the run's own directory, reached
 * through no link, and within the limits below. One that is not is LEFT OUT
 * of the envelope: it is not signed as if it were there, and the result is
 * signed all the same (the design: "an entry of the result whose bytes do not
 * travel is stored without a body"). What is hashed is the bytes as they are
 * on disk when the envelope is made.
 *
 * Nothing here writes a file, contacts a server, holds a credential or makes
 * anything trusted. An envelope shows that a result was not altered after it
 * was signed by whoever holds the run's key, and no more: see
 * docs/remote-result-format.md, "A signed result".
 */
import { generateKeyPairSync } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { checkEnvelopeSignatureWithKeyText, runPublicKeyOf } from "./envelope.ts";
import { signResultEnvelope } from "./envelope-signing.ts";
import { filesThatMayLeave, type RemoteResult } from "./result.ts";

/**
 * The engine's own limits on evidence that travels: the largest piece, the
 * most together, and the most pieces, in bytes and in number. The largest
 * picture a run keeps is 400,000 bytes (execute/capture.ts), so a larger file
 * under a picture's name is not one the run wrote. The total keeps a
 * submission, with its bytes in base64, under what the design lets a server
 * accept (6 MiB). The count is the envelope's own.
 */
export const EVIDENCE_LIMITS = { bytesEach: 500_000, bytesTogether: 3_600_000, pieces: 2_000 } as const;

/** The run was told to sign its result and could not make or write its key. Fixed words: no place on this machine is in them. */
export class RunKeyNotWritten extends Error {
  constructor() {
    super("The run's public key could not be made or written to the output directory, which must hold no key and no envelope yet. Nothing of the run was carried out.");
    this.name = "RunKeyNotWritten";
  }
}

/** The run was carried out and its result could not be signed. Fixed words: nothing of the result, the key or this machine is in them. */
export class RemoteResultNotSigned extends Error {
  constructor() {
    super("The run's result could not be signed. No record, result or envelope was left in the output directory.");
    this.name = "RemoteResultNotSigned";
  }
}

/** What a run that signs holds of its key: the public half as text, and a way to sign. Never the private half. */
export type RunKey = {
  /** The public half: the 32 bytes of an Ed25519 public key in base64url, as a server registers and stores it. */
  readonly publicKey: string;
  /**
   * The envelope for the run's result, as the text of `envelope.json`. `result` is the very bytes written as
   * `result.json`. `outDir` is the run's output directory, where the evidence the result names is looked for.
   * Once only: a key signs one envelope, whether or not that one could be made. Throws `RemoteResultNotSigned`,
   * in fixed words, if no envelope that stands can be made, and whenever it is asked a second time.
   */
  readonly envelopeFor: (of: { readonly result: Buffer; readonly outDir: string }) => Promise<string>;
};

/** What is signed: the run's ids, snapshots and signed sets, the result's bytes and the evidence that travels. */
type Signed = Parameters<typeof signResultEnvelope>[0];

const REFERENCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The bytes of one file named by a path inside the run's directory, or
 * nothing. Nothing unless it is a plain file that is really where its name
 * says: no link stands for it or for a directory on the way to it, so no name
 * can lead out of the directory. Nothing if it is empty or larger than `most`.
 */
async function plainFileInside(root: string, relative: string, most: number): Promise<Buffer | undefined> {
  const file = path.join(root, ...relative.split("/"));
  let handle: FileHandle | undefined;
  try {
    // The directory the file is in is the one its name says, with no link on the way. `root` is already real.
    if ((await realpath(path.dirname(file))) !== path.dirname(file)) return undefined;
    if (!(await lstat(file)).isFile()) return undefined;
    // Opened without following a link, and without waiting on something that is no file. What is asked next is
    // asked of what was opened, not of the name again.
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size === 0 || stats.size > most) return undefined;
    const bytes = await handle.readFile();
    return bytes.length === 0 || bytes.length > most ? undefined : bytes;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * The evidence that travels beside a result: each picture the result names
 * that is there to be sent, by the id the result gives it. The result is
 * read from the bytes that are signed. An id the result gives twice names no
 * one piece, and travels under neither.
 */
async function evidenceThatTravels(result: Buffer, outDir: string): Promise<{ reference: string; bytes: Buffer }[]> {
  const stated = JSON.parse(result.toString("utf8")) as RemoteResult;
  const mayLeave = new Set(filesThatMayLeave(stated));
  const named = (Array.isArray(stated?.evidence) ? stated.evidence : []).filter((entry) => typeof entry?.id === "string" && REFERENCE.test(entry.id) && typeof entry.path === "string" && mayLeave.has(entry.path));
  const once = named.filter((entry) => named.filter((other) => other.id === entry.id).length === 1);
  const root = await realpath(outDir);
  const travelling: { reference: string; bytes: Buffer }[] = [];
  let together = 0;
  for (const entry of once) {
    if (travelling.length >= EVIDENCE_LIMITS.pieces) break;
    const bytes = await plainFileInside(root, entry.path, Math.min(EVIDENCE_LIMITS.bytesEach, EVIDENCE_LIMITS.bytesTogether - together));
    if (bytes === undefined) continue;
    together += bytes.length;
    travelling.push({ reference: entry.id, bytes });
  }
  return travelling;
}

/**
 * Makes the key of one run: the run whose ids, snapshots and signed sets are
 * given here, of which this takes a copy of its own. Each call makes another
 * key. The private half stays in what this returns and cannot be had from it.
 */
export function makeRunKey(run: Omit<Signed, "result" | "evidence">): RunKey {
  const bound = {
    runId: run.runId,
    workspaceId: run.workspaceId,
    projectId: run.projectId,
    // Each entry copied: what signs takes from an entry only the two fields an envelope holds of it.
    snapshots: run.snapshots.map((entry) => ({ ...entry })),
    bindingSets: run.bindingSets.map((entry) => ({ ...entry })),
  };
  let asked = false;
  const pair = generateKeyPairSync("ed25519");
  const publicKey = String(pair.publicKey.export({ format: "jwk" }).x);
  // Held to the one spelling a server reads: a key that would not be read back as this one is not handed out.
  if (runPublicKeyOf(publicKey)?.equals(pair.publicKey) !== true) throw new RunKeyNotWritten();
  const sign = (of: Signed) => signResultEnvelope(of, pair.privateKey);
  return Object.freeze({
    publicKey,
    envelopeFor: async (of: Parameters<RunKey["envelopeFor"]>[0]) => {
      // Noted before anything is signed, and before what was handed over is looked at: whatever comes of this
      // call, there is no second.
      const again = asked;
      asked = true;
      try {
        if (again) throw new Error("asked twice");
        const { result, outDir } = of;
        const envelope = sign({ ...bound, result, evidence: await evidenceThatTravels(result, outDir) });
        // Checked as a server's backend checks it, with the key as it was written out, before it is handed on.
        if (checkEnvelopeSignatureWithKeyText(envelope, publicKey).found !== "stands") throw new Error("not signed");
        return `${JSON.stringify(envelope, null, 2)}\n`;
      } catch {
        // Whatever went wrong, none of its words are kept: they can name a place on this machine.
        throw new RemoteResultNotSigned();
      }
    },
  });
}
