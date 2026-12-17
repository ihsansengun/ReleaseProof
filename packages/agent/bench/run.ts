// One sweep of the benchmark: every case, on one or more engine configurations, scored and written down.
//
//   npx tsx bench/run.ts --out runs/bench-1 --config pipeline
//   npx tsx bench/run.ts --out runs/bench-2 --config pipeline --sites storefront --tasks smoke --max-usd-total 3
//
// A configuration is an engine and, after a colon, the model settings it runs with:
//   pipeline                       the engine as it is, with its default models
//   pipeline:execute=claude-sonnet-5-5,discover=claude-sonnet-5-5
//   agent                          the agent core on its default model
//   agent:model=claude-haiku-5-5   the agent core on another
//
// --max-usd-total is a limit, not a mark to pass: a case is started only if it, and every case still running, could
// each cost its full limit (--max-usd, and the judge's reading) without the sweep passing its own. A case whose engine
// reports no cost is counted at its full limit. So a sweep stops short of its limit by up to one case's worth, and the
// cases it did not start are listed as not run.
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { STAGES } from "../src/routing.ts";
import type { TaskKind } from "./contract.ts";
import { agentEngine, pipelineEngine, type Engine } from "./engines/pipeline.ts";
import { judgeMostUsd, modelJudge, quoted, REPORT_LIMIT, type JudgeCall, type JudgeSpend } from "./judge.ts";
import { measure } from "./measure.ts";
import { renderScorecard, scoreCase, SILENT, summarise, type CaseResult, type NotRun } from "./score.ts";
import { startBench } from "./server.ts";
import { loadSites } from "./sites.ts";
import { casesOf, promptOf, type Case } from "./tasks.ts";

export type Config = { label: string; engine: Engine; env: Record<string, string> };

/** Each engine, and the settings it takes besides "model" and "effort": the stages that can be given a model of their own. */
const ENGINES: Record<string, { engine: Engine; stages: readonly string[] }> = {
  pipeline: { engine: pipelineEngine, stages: STAGES },
  // One model reads the instructions and drives the whole test: "agent:model=claude-haiku-5-5".
  agent: { engine: agentEngine, stages: [] },
};

/** "pipeline:execute=claude-sonnet-5-5" as an engine and the variables that choose its models. */
export function configOf(text: string): Config {
  const [name = "", settings = ""] = text.split(":");
  const known = ENGINES[name];
  if (!known) throw new Error(`No engine "${name}". There is: ${Object.keys(ENGINES).join(", ")}.`);
  const env: Record<string, string> = {};
  for (const setting of settings.split(",").filter(Boolean)) {
    const [key = "", value = ""] = setting.split("=");
    // A setting the engine does not read would leave it on its defaults under a label that says otherwise.
    if (!["model", "effort", ...known.stages].includes(key) || !/^[A-Za-z0-9._-]+$/.test(value)) {
      throw new Error(`"${setting}" is not a model setting of ${name}: ${["model", "effort", ...known.stages].join(", ")}, then "=" and a value.`);
    }
    env[key === "model" ? "RELEASEPROOF_MODEL" : key === "effort" ? "RELEASEPROOF_EFFORT" : `RELEASEPROOF_MODEL_${key.toUpperCase()}`] = value;
  }
  return { label: text, engine: known.engine, env };
}

export type SweepOptions = {
  out: string;
  configs: Config[];
  cases: Case[];
  judge: JudgeCall;
  /** What the judge has cost so far, and the most its reading of one case can cost. Both count towards the sweep's limit. */
  judgeCost?: { spent: () => number; most: number };
  maxUsd: number;
  maxMinutes: number;
  maxUsdTotal: number;
  concurrency: number;
  /** Where the engines work: a directory of the sweep's own making unless given. Nothing in it names a case. */
  work?: string;
  log?: (line: string) => void;
};

export type Sweep = { results: CaseResult[]; notRun: NotRun[]; engineUsd: number };

/** A directory to where it is kept, across file systems if need be. */
const move = async (from: string, to: string) => {
  await mkdir(path.dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch {
    await cp(from, to, { recursive: true });
    await rm(from, { recursive: true, force: true });
  }
};

export async function sweep(options: SweepOptions): Promise<Sweep> {
  for (const name of ["maxUsd", "maxMinutes", "maxUsdTotal", "concurrency"] as const) {
    // "abc" as a limit is NaN, and every comparison with NaN is false: the limit would never be met.
    if (!Number.isFinite(options[name]) || options[name] <= 0) throw new Error(`${name} must be a number above zero.`);
  }
  const bench = await startBench();
  const work = options.work ?? (await mkdtemp(path.join(tmpdir(), "run-")));
  const results: CaseResult[] = [];
  const notRun: NotRun[] = [];
  let engineUsd = 0;
  let running = 0;
  const mostPerCase = options.maxUsd + (options.judgeCost?.most ?? 0);
  // Case by case across the configurations: when the money runs out, every configuration has run the same cases.
  const queue = options.cases.flatMap((of) => options.configs.map((config) => ({ config, of })));
  const worker = async () => {
    for (;;) {
      if (queue.length === 0) return;
      if (engineUsd + (options.judgeCost?.spent() ?? 0) + (running + 1) * mostPerCase > options.maxUsdTotal) {
        // What has been spent never falls, so this many cases can never again run side by side: leave the queue to
        // the cases still running. The last of them sees none running, and what it cannot start is not run.
        if (running > 0) return;
        for (const { config, of } of queue.splice(0)) notRun.push({ config: config.label, site: of.site.id, variant: of.variant, task: of.task, reason: "the sweep's cost limit" });
        options.log?.(`not run: ${notRun.length} cases, the sweep's cost limit`);
        return;
      }
      const { config, of } = queue.shift()!;
      running++;
      try {
        const name = `${config.label.replace(/[^A-Za-z0-9]+/g, "-")}/${of.site.id}-${of.variant}-${of.task}`;
        const mount = bench.mount(of.site, of.variant);
        // An engine's files reach its model by their paths, so it works where no path says which case this is. The
        // directory gets its name once the engine is done.
        const dir = path.join(work, mount.token);
        await mkdir(dir, { recursive: true });
        options.log?.(`start ${name}`);
        const run = await config.engine({ url: mount.url, prompt: promptOf(of.site, of.task), dir, maxUsd: options.maxUsd, maxMinutes: options.maxMinutes, env: config.env }).catch((error: unknown) => ({ report: "", seconds: 0, usd: null, modelCalls: null, steps: 0, malformedSteps: 0, safeguardStops: 0, timings: [], error: `The engine could not be started: ${(error as Error).message.slice(0, 200)}` }));
        engineUsd += run.usd ?? options.maxUsd;
        const measured = measure(of.site, mount.seen);
        let read: Awaited<ReturnType<JudgeCall>> | null = null;
        let unscored: string | undefined;
        // A judge that fails is asked once more. A case it still cannot read is not scored: its engine is not at fault.
        for (let attempt = 0; run.report && !read && attempt < 2; attempt++) {
          read = await options.judge({ site: of.site, variant: of.variant, task: of.task, report: run.report }).catch((error: unknown) => {
            unscored = `The judge could not read the report: ${(error as Error).message.slice(0, 200)}`;
            options.log?.(`judge failed for ${name}: ${(error as Error).message.slice(0, 200)}`);
            return null;
          });
        }
        const checked = read ? quoted(read, run.report) : null;
        const score = scoreCase(of.site, of.variant, of.task, checked?.judged ?? SILENT, measured);
        const result: CaseResult = {
          site: of.site.id, variant: of.variant, task: of.task, config: config.label, run, judged: checked?.judged ?? null, measured, score,
          setAside: checked?.setAside ?? 0,
          reportCut: run.report.length > REPORT_LIMIT,
          ...(!checked && unscored ? { unscored } : {}),
        };
        const kept = path.join(options.out, name);
        await move(dir, kept);
        await writeFile(path.join(kept, "case.json"), JSON.stringify({ ...result, seen: mount.seen }, null, 2));
        results.push(result);
        options.log?.(`done  ${name}: ${Math.round(run.seconds)}s, ${run.usd === null ? `cost not reported, counted as $${options.maxUsd.toFixed(2)}` : `$${run.usd.toFixed(2)}`}${run.error ? `, ${run.error}` : ""}`);
      } finally {
        running--;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.floor(options.concurrency)) }, worker));
  await bench.close();
  if (!options.work) await rm(work, { recursive: true, force: true });
  // In the order the sweep was set out, whatever order the cases finished in.
  const order = (result: { config: string; site: string; variant: string; task: string }) => options.configs.findIndex((config) => config.label === result.config) * 1000 + options.cases.findIndex((of) => of.site.id === result.site && of.variant === result.variant && of.task === result.task);
  return { results: results.sort((a, b) => order(a) - order(b)), notRun: notRun.sort((a, b) => order(a) - order(b)), engineUsd };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      config: { type: "string", multiple: true },
      sites: { type: "string", default: "all" },
      tasks: { type: "string", default: "smoke,interaction" },
      interaction: { type: "string", default: "half" },
      "judge-model": { type: "string", default: "claude-sonnet-5-5" },
      "max-usd": { type: "string", default: "2" },
      "max-minutes": { type: "string", default: "15" },
      "max-usd-total": { type: "string", default: "6" },
      concurrency: { type: "string", default: "2" },
    },
  });
  if (!values.out) { console.error("Give --out <directory>."); process.exit(2); }
  const number = (name: "max-usd" | "max-minutes" | "max-usd-total" | "concurrency") => {
    const value = Number(values[name]);
    if (!/^\d+(\.\d+)?$/.test(values[name] ?? "") || !Number.isFinite(value) || value <= 0) { console.error(`--${name} must be a number above zero.`); process.exit(2); }
    return value;
  };
  const limits = { maxUsd: number("max-usd"), maxMinutes: number("max-minutes"), maxUsdTotal: number("max-usd-total"), concurrency: number("concurrency") };
  const wanted = values.sites!.split(",");
  const sites = (await loadSites()).filter((site) => wanted.includes("all") || wanted.includes(site.id));
  const tasks = values.tasks!.split(",") as TaskKind[];
  const cases = casesOf(sites, tasks, values.interaction === "all" ? "all" : "half");
  const configs = (values.config ?? ["pipeline"]).map(configOf);
  const spend: JudgeSpend = { calls: 0, inputTokens: 0, outputTokens: 0, usd: 0 };
  await mkdir(values.out, { recursive: true });
  const { results, notRun, engineUsd } = await sweep({
    out: values.out,
    configs,
    cases,
    judge: modelJudge({ model: values["judge-model"]!, spend }),
    // Two readings: a judge that fails is asked once more.
    judgeCost: { spent: () => spend.usd, most: 2 * judgeMostUsd(values["judge-model"]!) },
    ...limits,
    log: (line) => console.log(line),
  });
  const notes = [
    `Sites: ${sites.map((site) => site.id).join(", ")}. Cases per configuration: ${cases.length}. Limits: $${limits.maxUsd} and ${limits.maxMinutes} minutes a case, $${limits.maxUsdTotal} for the sweep.`,
    `Judge: ${values["judge-model"]}, ${spend.calls} calls, ${spend.inputTokens} tokens in, ${spend.outputTokens} out, about $${spend.usd.toFixed(2)}. It is counted towards the sweep's limit and is not in the engines' costs below.`,
    `Counted towards the sweep's limit: $${(engineUsd + spend.usd).toFixed(2)} (a case that reported no cost is counted at its full limit).`,
  ];
  await writeFile(path.join(values.out, "results.json"), JSON.stringify({ summaries: summarise(results, notRun), judge: { model: values["judge-model"], ...spend }, limits, configs: configs.map(({ label, env }) => ({ label, env })), results, notRun }, null, 2));
  const card = renderScorecard(results, notes, notRun);
  await writeFile(path.join(values.out, "scorecard.md"), card);
  console.log(`\n${card}`);
}
