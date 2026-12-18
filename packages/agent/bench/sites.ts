// The benchmark's sites: every file in `bench/sites/` that exports a `site`.
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Site } from "./contract.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Every site, or only the one named: a file still being written does not keep the others from loading. */
export async function loadSites(only?: string): Promise<Site[]> {
  const files = (await readdir(path.join(here, "sites"))).filter((name) => name.endsWith(".ts") && (!only || only === "all" || name === `${only}.ts`)).sort();
  const sites: Site[] = [];
  for (const file of files) sites.push(((await import(pathToFileURL(path.join(here, "sites", file)).href)) as { site: Site }).site);
  return sites;
}
