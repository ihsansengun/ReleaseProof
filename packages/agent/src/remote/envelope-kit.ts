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
 * Nothing here signs: a server never signs a result, and what signs one is not handed on. Nothing here gives a
 * verdict, makes a key or reads a private one. It is used by no run and by no source file of the engine.
 */
export { checkEnvelopeSignature, checkEnvelopeSignatureWithKeyText, ENVELOPE_REFUSALS, ResultEnvelope, signedEnvelopeText } from "./envelope.ts";
export type { EnvelopeSignatureFinding, EnvelopeStatement } from "./envelope.ts";
