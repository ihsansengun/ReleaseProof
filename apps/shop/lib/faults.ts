// Server-side only. Which planted faults are switched on: see FAULTS.md, which is never served and never given to
// anything that drafts or carries out checks. Nothing here reaches a browser: only what a fault changes does.

export const FAULT_NAMES = [
  "points-rounding",
  "payment-not-settled",
  "search-letter-case",
  "price-sort-text",
  "product-page-old-price",
  "register-mismatch-message",
  "cart-quantity-one-removes",
  "subtotal-quantity-cap",
] as const;
export type FaultName = (typeof FAULT_NAMES)[number];

/**
 * The faults that are on. `SHOP_PLANTED_FAULTS` is a comma-separated list and needs no test mode, so that a public
 * deployment can have faults without the test fixtures; "none" in it stands for nothing. `SHOP_PLANTED_FAULT`, one
 * name, works as it always has: only with `TEST_MODE=1`. Read on every call, so a test can change it.
 */
export function activeFaults(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const on = new Set<string>();
  const single = env.SHOP_PLANTED_FAULT?.trim();
  if (env.TEST_MODE === "1" && single) on.add(single);
  for (const entry of (env.SHOP_PLANTED_FAULTS ?? "").split(",")) {
    const name = entry.trim();
    if (name && name !== "none") on.add(name);
  }
  return on;
}

export const faultOn = (name: FaultName): boolean => activeFaults().has(name);

/** Names asked for that are not faults this shop has. */
export const unknownFaults = (env: NodeJS.ProcessEnv = process.env): string[] =>
  [...activeFaults(env)].filter((name) => !(FAULT_NAMES as readonly string[]).includes(name));
