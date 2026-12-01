/**
 * The envelope kit (stage E1 of docs/design/RESULT-ENVELOPE.md): what a server needs to check the signature of
 * a result envelope exactly as this engine does, and nothing else. Design: "Verification: the backend checks
 * one thing, the database the rest", and "Engine changes".
 *
 * A server does not write the signed text or the signature check a second time. It is handed this module, built
 * into one file by `scripts/build-envelope-kit.mts` (which writes where it is told: the file is kept in the
 * server's own repository, with the hash this package pins for it), and the engine's vectors to hold its copy
 * and its database to.
 *
 * Two things the built file leaves outside itself, which the hash of its bytes therefore does not hold:
 *   - the schema library (zod). What an id may be is its rule. The kit was built and tested with zod 4.6.7 (this
 *     package names ^4.6.7); a server names that version exactly, and runs the vectors, which hold each form of
 *     an id, with the library it has. `test/remote-envelope-kit.test.ts` holds the version here.
 *   - the runtime. The file is for Node (20 or later): it uses `node:crypto`, the global `Buffer` and BigInt. It
 *     does not run in an edge runtime that has no `Buffer`.
 *
 * When a key is offered for a run, a server asks `isRunPublicKeyText` and stores the key only on a yes. When a
 * result arrives it calls `checkEnvelopeSignatureWithKeyText`, with the run's key as the text it stores. That check refuses
 * a key for its spelling and for its point (another spelling, bytes that are no point, a weak point: see `runPublicKeyOf` in envelope.ts).
 * Neither throws. The engine has a form of the check that takes a key object and asks nothing of its point
 * (`checkEnvelopeSignature`). It is NOT handed on: a server has only the form that checks the point.
 *
 * Nothing here signs: a server never signs a result, and what signs one is not handed on. Nothing here gives a
 * verdict, makes a key or reads a private one. It is used by no run and by no source file of the engine.
 */
export { checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, isRunPublicKeyText, ResultEnvelope, signedEnvelopeText } from "./envelope.ts";
export type { EnvelopeSignatureFinding, EnvelopeStatement } from "./envelope.ts";
