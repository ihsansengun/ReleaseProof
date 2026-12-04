// Types of rules.mjs: see that file.
export declare const MODEL_API_HOST: "api.anthropic.com";
export declare const MODEL_API_PATH: "/v1/messages";
export declare const MODEL_API_URL: "https://api.anthropic.com/v1/messages";
export declare const MODEL_API_VERSION: string;
export declare const KEY_STANDS_FOR: "<ANTHROPIC_API_KEY>";
export declare const NOT_KEPT_STANDS_FOR: string;
export declare const BODY_LIMIT_BYTES: number;
export declare const NOT_SENT: Readonly<{ key: string; body: string; heldTo: string }>;
/** What one request's body is held to: the approved fingerprint of the first request, or of the repair's template. */
export type HeldTo = { firstAskSha256: string } | { repairTemplateSha256: string };
export declare function sha256Hex(text: string): string;
export declare function requestText(key: string, body: string): string;
export declare function requestFingerprint(body: string): string;
export declare function repairTemplateOf(body: string): string | undefined;
export declare function checkRequest(key: unknown, body: unknown, heldTo: unknown): { text: string } | { notSent: string };
