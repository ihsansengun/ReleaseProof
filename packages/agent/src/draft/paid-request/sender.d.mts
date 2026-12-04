// Types of sender.mjs: see that file.
import type { Duplex, Readable, Writable } from "node:stream";
export declare const SENDER_LIMITS: Readonly<{ inputBytes: number; connectMs: number; lifetimeMs: number }>;
export declare const REFUSED: Readonly<{ started: string; input: string; notConnected: string }>;
export declare function senderEnvironment(): Record<string, string>;
export declare const MACOS_OWN: Readonly<{ name: string; value: RegExp }>;
export declare function startedAsSender(proc: { env: Readonly<Record<string, string | undefined>>; execArgv: readonly string[]; argv: readonly string[]; channel?: unknown; platform?: string; cwd(): string }): boolean;
export declare function connectToApi(): Promise<Duplex>;
export declare function serve(io: { input: Readable; output: Writable; startedRight: boolean; connect?: () => Promise<Duplex> }): Promise<number>;
