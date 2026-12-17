// The engine, started the way the hosted job starts it for a test of a website address: the customer's words as the
// criteria, a read-only run confined to the site, the same flags, on either of its cores. What it writes is read back
// into the benchmark's shared terms.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RunReport } from "../../src/schema.ts";
import type { AgentRun } from "../score.ts";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export type EngineInput = {
  /** The page to test: "http://127.0.0.1:4100/k3f9a2/". */
  url: string;
  /** The customer's words. */
  prompt: string;
  /** A directory of this case's own. */
  dir: string;
  maxUsd: number;
  maxMinutes: number;
  /** Variables for the engine beyond the caller's own: model choices. */
  env?: Record<string, string>;
};

export type Engine = (input: EngineInput) => Promise<AgentRun>;

/** What a run can cost beyond its own limit: the limit is asked before each model call, and each scenario running side by side may make one more. */
export const OVERSHOOT_USD = 0.3;

const read = async <T>(file: string): Promise<T | undefined> => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return undefined;
  }
};

/**
 * Why a run did not go to its end, when it did not. A run its cost limit or the model's failures cut short says so
 * only in the scenario it stopped: the limit is asked before each call, so spending rarely passes it and the run as a
 * whole is not marked as stopped.
 */
export function endedEarly(report: Pick<RunReport, "stopped" | "results" | "usage">): string | undefined {
  const cut = report.results.find((result) => /budget exhausted|limit (of|would)|^The model API /i.test(result.reason))?.reason;
  const failed = report.usage?.apiErrors[0];
  return report.stopped ?? cut ?? (failed ? `The model API ${failed.error} (${failed.stage})` : undefined);
}

/** The engine's command line, with whatever chooses the core that carries the test out. */
const cliEngine = (core: string[]): Engine => async ({ url, prompt, dir, maxUsd, maxMinutes, env }) => {
  const at = new URL(url);
  const inDir = path.join(dir, "in");
  const outDir = path.join(dir, "out");
  await mkdir(inDir, { recursive: true });
  await writeFile(path.join(inDir, "ticket.json"), JSON.stringify({ key: "QT-1", fields: { summary: "Acceptance criteria", description: prompt, comment: { comments: [] } } }));
  await writeFile(path.join(inDir, "pull-request.json"), JSON.stringify({ repo: "releaseproof/quick-test", number: 1, title: "Quick test run", body: "", headSha: "0".repeat(40), headRef: "quick-test", baseRef: "main", files: [] }));
  await writeFile(path.join(inDir, "manifest.json"), JSON.stringify({ baseUrl: at.origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath: at.pathname }));
  const args = [
    "src/cli.ts", "run",
    "--ticket", path.join(inDir, "ticket.json"),
    "--pr-file", path.join(inDir, "pull-request.json"),
    "--manifest", path.join(inDir, "manifest.json"),
    "--out", outDir,
    "--live", path.join(dir, "live"),
    "--allow-sha-mismatch",
    "--trust-local-docs",
    "--questions", "assume",
    "--max-usd", maxUsd.toFixed(2),
    "--max-minutes", String(maxMinutes),
    "--concurrency", "2",
    ...core,
  ];
  const started = Date.now();
  const log: string[] = [];
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", ...args], { cwd: packageRoot, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const keep = (chunk: Buffer) => { log.push(chunk.toString("utf8")); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    // The engine has its own limit; this one is for an engine that does not come back at all.
    const timer = setTimeout(() => child.kill("SIGKILL"), (maxMinutes + 5) * 60_000);
    child.on("close", (status) => { clearTimeout(timer); resolve(status); });
    child.on("error", () => { clearTimeout(timer); resolve(null); });
  });
  const seconds = (Date.now() - started) / 1000;
  await writeFile(path.join(dir, "engine.log"), log.join(""));
  const report = await read<RunReport>(path.join(outDir, "run.json"));
  const text = await readFile(path.join(outDir, "report.md"), "utf8").catch(() => "");
  if (!report) {
    const last = log.join("").trim().split("\n").slice(-3).join(" / ").slice(0, 300);
    return { report: "", seconds, usd: null, modelCalls: null, steps: 0, malformedSteps: 0, safeguardStops: 0, timings: [], error: `The engine wrote no report (exit ${code ?? "none"}): ${last}` };
  }
  const early = endedEarly(report);
  const steps = report.results.flatMap((result) => result.steps);
  const timing = Object.values(report.usage?.timing ?? {});
  return {
    report: text,
    seconds,
    usd: report.usage?.estimatedUsd ?? null,
    modelCalls: report.usage?.total.calls ?? null,
    steps: steps.length,
    malformedSteps: steps.filter((step) => !step.ok && step.summary.startsWith("Invalid input")).length,
    safeguardStops: report.results.filter((result) => result.safeguards?.stop !== undefined).length,
    timings: report.timings,
    ...(timing.length > 0 ? { modelSeconds: timing.reduce((sum, stage) => sum + stage.modelMs, 0) / 1000, actionSeconds: timing.reduce((sum, stage) => sum + stage.toolMs, 0) / 1000 } : {}),
    ...(early ? { error: `The run ended early: ${early}`.slice(0, 300) } : {}),
  };
};

/** The engine as the hosted job runs it today: analyse, plan, discover, then a browser for each check. */
export const pipelineEngine: Engine = cliEngine([]);

/** The agent core: one agent that reads the instructions, then tests in one browser session. */
export const agentEngine: Engine = cliEngine(["--core", "agent"]);
