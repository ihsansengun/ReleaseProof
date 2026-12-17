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
// --max-usd-total is a limit, not a mark to pass: a case is started on every configuration or on none, and only if
// each of them, and every case still running, could cost its full limit (--max-usd, the little an engine can go past
// its own limit, and the judge's reading) without the sweep passing its own. A case whose engine reports no cost is
// counted at its full limit. So a sweep stops short of its limit by up to one case's worth, and the cases it did not
// start are listed as not run. The limit holds as far as each engine and the judge keep to theirs.
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { agentRoutingFromEnv, OPUS, routingFromEnv, STAGES } from "../src/routing.ts";
import type { TaskKind } from "./contract.ts";
import { agentEngine, OVERSHOOT_USD, pipelineEngine, type Engine } from "./engines/pipeline.ts";
import { judgeMostUsd, modelJudge, quoted, REPORT_LIMIT, type JudgeCall, type JudgeSpend } from "./judge.ts";
import { measure } from "./measure.ts";
import { renderScorecard, scoreCase, SILENT, summarise, type CaseResult, type NotRun } from "./score.ts";
import { startBench } from "./server.ts";
import { loadSites } from "./sites.ts";
import { casesOf, promptOf, type Case } from "./tasks.ts";

export type Config = { label: string; engine: Engine; env: Record<string, string> };

/**
 * Each engine: the settings it takes besides "model" and "effort" (the stages that can be given a model of their own),
 * and its own reading of the variables those make, which refuses what the engine would refuse.
 */
const ENGINES: Record<string, { engine: Engine; stages: readonly string[]; check: (env: Record<string, string>) => unknown }> = {
  pipeline: { engine: pipelineEngine, stages: STAGES, check: (env) => routingFromEnv(env) },
  // One model reads the instructions and drives the whole test: "agent:model=claude-haiku-5-5".
  agent: { engine: agentEngine, stages: [], check: (env) => [routingFromEnv(env), agentRoutingFromEnv(env)] },
};

/** "pipeline:execute=claude-sonnet-5-5" as an engine and the variables that choose its models. */
export function configOf(text: string): Config {
  const [name = "", settings = "", ...more] = text.split(":");
  const known = ENGINES[name];
  if (!known) throw new Error(`No engine "${name}". There is: ${Object.keys(ENGINES).join(", ")}.`);
  if (more.length > 0) throw new Error(`"${text}" has more than one ":". Settings follow the engine's name, with commas between them.`);
  const env: Record<string, string> = {};
  for (const setting of settings.split(",").filter(Boolean)) {
    const [key = "", value = "", ...rest] = setting.split("=");
    // A setting the engine does not read would leave it on its defaults under a label that says otherwise.
    if (rest.length > 0 || !["model", "effort", ...known.stages].includes(key) || !/^[A-Za-z0-9._-]+$/.test(value)) {
      throw new Error(`"${setting}" is not a model setting of ${name}: ${["model", "effort", ...known.stages].join(", ")}, then "=" and a value.`);
    }
    const variable = key === "model" ? "RELEASEPROOF_MODEL" : key === "effort" ? "RELEASEPROOF_EFFORT" : `RELEASEPROOF_MODEL_${key.toUpperCase()}`;
    if (variable in env) throw new Error(`"${text}" sets ${key} twice.`);
    env[variable] = value;
    // Naming the dearest model here is asking for it: the engine's own switch for it is set with it.
    if (value === OPUS) env.RELEASEPROOF_ALLOW_OPUS = "on";
  }
  // A model or effort the engine does not know is refused here, before anything is spent or counted as spent.
  try {
    known.check(env);
  } catch (error) {
    throw new Error(`"${text}": ${(error as Error).message}`);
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
  /** What an engine can cost beyond its own limit, set aside for each case with the limit itself. */
  overshootUsd?: number;
  maxUsd: number;
  maxMinutes: number;
  maxUsdTotal: number;
  concurrency: number;
  /** Where the engines work: a directory of the sweep's own making unless given. Nothing in it names a case. */
  work?: string;
  log?: (line: string) => void;
};

export type Sweep = { results: CaseResult[]; notRun: NotRun[]; engineUsd: number };

/** A directory to where it is kept, across file systems if need be. What an earlier sweep left there is replaced. */
const move = async (from: string, to: string) => {
  await mkdir(path.dirname(to), { recursive: true });
  await rm(to, { recursive: true, force: true });
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true });
    await rm(from, { recursive: true, force: true });
  }
};

export async function sweep(options: SweepOptions): Promise<Sweep> {
  for (const name of ["maxUsd", "maxMinutes", "maxUsdTotal", "concurrency"] as const) {
    // "abc" as a limit is NaN, and every comparison with NaN is false: the limit would never be met.
    if (!Number.isFinite(options[name]) || options[name] <= 0) throw new Error(`${name} must be a number above zero.`);
  }
  const labels = options.configs.map((config) => config.label);
  // Two columns under one name would be one column, and the second's files would replace the first's.
  if (new Set(labels).size !== labels.length) throw new Error("Each configuration can be given once.");
  const bench = await startBench();
  const work = options.work ?? (await mkdtemp(path.join(tmpdir(), "run-")));
  const results: CaseResult[] = [];
  const notRun: NotRun[] = [];
  let engineUsd = 0;
  let running = 0;
  const mostPerCase = options.maxUsd + (options.overshootUsd ?? 0) + (options.judgeCost?.most ?? 0);
  type Job = { config: Config; of: Case };
  const left = (job: Job, reason: string) => notRun.push({ config: job.config.label, site: job.of.site.id, variant: job.of.variant, task: job.of.task, reason });
  // A case is given to every configuration or to none, so that every column of the scorecard is over the same cases.
  const rows: Job[][] = options.cases.map((of) => options.configs.map((config) => ({ config, of })));
  /** Jobs of a case already begun: each has its money set aside. */
  const admitted: Job[] = [];
  /** Configurations whose engine wrote nothing at all: asking them again would use the limit and learn nothing. */
  const silent = new Set<string>();
  const worker = async () => {
    for (;;) {
      if (admitted.length === 0) {
        const next = rows[0];
        if (!next) return;
        if (engineUsd + (options.judgeCost?.spent() ?? 0) + (running + next.length) * mostPerCase > options.maxUsdTotal) {
          // What has been spent never falls, so this case can never be begun beside what is running: leave it to the
          // cases still running. The last of them sees none running, and what it cannot begin is not run.
          if (running > 0) return;
          for (const row of rows.splice(0)) for (const job of row) left(job, "the sweep's cost limit");
          options.log?.(`not run: ${notRun.length} cases, the sweep's cost limit`);
          return;
        }
        admitted.push(...rows.shift()!);
      }
      const job = admitted.shift()!;
      const { config, of } = job;
      if (silent.has(config.label)) {
        left(job, "this configuration's engine wrote no report on an earlier case");
        continue;
      }
      running++;
      const name = `${config.label.replace(/[^A-Za-z0-9]+/g, "-")}/${of.site.id}-${of.variant}-${of.task}`;
      let counted = false;
      try {
        const mount = bench.mount(of.site, of.variant);
        // An engine's files reach its model by their paths, so it works where no path says which case this is. The
        // directory gets its name once the engine is done.
        const dir = path.join(work, mount.token);
        await mkdir(dir, { recursive: true });
        options.log?.(`start ${name}`);
        const run = await config.engine({ url: mount.url, prompt: promptOf(of.site, of.task), dir, maxUsd: options.maxUsd, maxMinutes: options.maxMinutes, env: config.env }).catch((error: unknown) => ({ report: "", seconds: 0, usd: null, modelCalls: null, steps: 0, malformedSteps: 0, safeguardStops: 0, timings: [], error: `The engine could not be started: ${(error as Error).message.slice(0, 200)}` }));
        engineUsd += run.usd ?? options.maxUsd;
        counted = true;
        if (!run.report && run.usd === null) silent.add(config.label);
        const measured = measure(of.site, mount.seen);
        let checked: ReturnType<typeof quoted> | null = null;
        let unscored: string | undefined;
        // A judge that fails, or whose reading has claims the report's words do not bear out, is asked once more. A
        // case it cannot read at all is not scored: its engine is not at fault.
        for (let attempt = 0; run.report && attempt < 2; attempt++) {
          const read = await options.judge({ site: of.site, variant: of.variant, task: of.task, report: run.report }).catch((error: unknown) => {
            unscored = `The judge could not read the report: ${(error as Error).message.slice(0, 200)}`;
            options.log?.(`judge failed for ${name}: ${(error as Error).message.slice(0, 200)}`);
            return null;
          });
          if (!read) continue;
          const now = quoted(read, run.report);
          if (!checked || now.setAside < checked.setAside) checked = now;
          if (checked.setAside === 0) break;
        }
        const score = scoreCase(of.site, of.variant, of.task, checked?.judged ?? SILENT, measured);
        const result: CaseResult = {
          site: of.site.id, variant: of.variant, task: of.task, config: config.label, run, judged: checked?.judged ?? null, measured, score,
          setAside: checked?.setAside ?? 0,
          reportCut: run.report.length > REPORT_LIMIT,
          ...(!checked && unscored ? { unscored } : {}),
        };
        results.push(result);
        options.log?.(`done  ${name}: ${Math.round(run.seconds)}s, ${run.usd === null ? `cost not reported, counted as $${options.maxUsd.toFixed(2)}` : `$${run.usd.toFixed(2)}`}${run.error ? `, ${run.error}` : ""}`);
        // The result stands whatever becomes of its files.
        const kept = path.join(options.out, name);
        await move(dir, kept).then(() => writeFile(path.join(kept, "case.json"), JSON.stringify({ ...result, seen: mount.seen }, null, 2))).catch((error: unknown) => options.log?.(`the files of ${name} could not be kept: ${(error as Error).message.slice(0, 200)}`));
      } catch (error) {
        // Nothing of one case ends the sweep: the others are still running, and still spending.
        if (!counted) engineUsd += options.maxUsd;
        left(job, `the benchmark itself failed on it: ${(error as Error).message.slice(0, 200)}`);
        options.log?.(`failed ${name}: ${(error as Error).message.slice(0, 200)}`);
      } finally {
        running--;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, Math.floor(options.concurrency)) }, worker));
  } finally {
    await bench.close();
    if (!options.work) await rm(work, { recursive: true, force: true });
  }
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
      "max-usd-total": { type: "string", default: "8" },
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
  const every = await loadSites();
  // A name that matches nothing would be an empty sweep, and a green one.
  const unknown = [...wanted.filter((id) => id !== "all" && !every.some((site) => site.id === id)), ...values.tasks!.split(",").filter((task) => task !== "smoke" && task !== "interaction")];
  if (unknown.length > 0) { console.error(`Not a site or a task of the benchmark: ${unknown.join(", ")}. Sites: ${every.map((site) => site.id).join(", ")}. Tasks: smoke, interaction.`); process.exit(2); }
  const sites = every.filter((site) => wanted.includes("all") || wanted.includes(site.id));
  const tasks = values.tasks!.split(",") as TaskKind[];
  const cases = casesOf(sites, tasks, values.interaction === "all" ? "all" : "half");
  let configs: Config[];
  try {
    configs = (values.config ?? ["pipeline"]).map(configOf);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
  if (new Set(configs.map((config) => config.label)).size !== configs.length) { console.error("Each configuration can be given once."); process.exit(2); }
  const spend: JudgeSpend = { calls: 0, inputTokens: 0, outputTokens: 0, usd: 0 };
  await mkdir(values.out, { recursive: true });
  const { results, notRun, engineUsd } = await sweep({
    out: values.out,
    configs,
    cases,
    judge: modelJudge({ model: values["judge-model"]!, spend }),
    // Two readings: a judge that fails is asked once more.
    judgeCost: { spent: () => spend.usd, most: 2 * judgeMostUsd(values["judge-model"]!) },
    overshootUsd: OVERSHOOT_USD,
    ...limits,
    log: (line) => console.log(line),
  });
  const notes = [
    `Sites: ${sites.map((site) => site.id).join(", ")}. Cases per configuration: ${cases.length}. Limits: $${limits.maxUsd} and ${limits.maxMinutes} minutes a case, $${limits.maxUsdTotal} for the sweep.`,
    `Judge: ${values["judge-model"]}, ${spend.calls} calls, ${spend.inputTokens} tokens in, ${spend.outputTokens} out, about $${spend.usd.toFixed(2)}. It is counted towards the sweep's limit and is not in the engines' costs below.`,
    `Counted towards the sweep's limit: $${(engineUsd + spend.usd).toFixed(2)} (a case that reported no cost is counted at its full limit, and a reading the judge failed at is counted at the most it could have cost).`,
  ];
  await writeFile(path.join(values.out, "results.json"), JSON.stringify({ summaries: summarise(results, notRun), judge: { model: values["judge-model"], ...spend }, limits, configs: configs.map(({ label, env }) => ({ label, env })), results, notRun }, null, 2));
  const card = renderScorecard(results, notes, notRun);
  await writeFile(path.join(values.out, "scorecard.md"), card);
  console.log(`\n${card}`);
}
