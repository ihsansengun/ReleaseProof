// Serves both copies of one site (or of all of them) until stopped: `npx tsx bench/preview.ts storefront`.
import { startBench } from "./server.ts";
import { loadSites } from "./sites.ts";

const wanted = process.argv[2];
const sites = await loadSites(wanted);
if (sites.length === 0) { console.error(`No site "${wanted}".`); process.exit(1); }
const bench = await startBench();
for (const site of sites) for (const variant of ["control", "defective"] as const) console.log(`${site.id} ${variant}: ${bench.mount(site, variant).url}`);
