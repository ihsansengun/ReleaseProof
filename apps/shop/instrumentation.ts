/** Runs once when the server starts: creates and seeds the database before the first request, and says when the
 * planted-fault setting names something this shop does not have, so that a typing mistake is not taken for a pass. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { db } = await import("./lib/db");
  const { unknownFaults } = await import("./lib/faults");
  db();
  const unknown = unknownFaults();
  if (unknown.length > 0) console.warn(`SHOP_PLANTED_FAULTS names ${unknown.length} unknown entr${unknown.length === 1 ? "y" : "ies"}: ${unknown.join(", ")}`);
}
