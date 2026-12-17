// One sweep of the benchmark: every case, on one or more engine configurations, scored and written down.
//
//   npx tsx bench/run.ts --out runs/bench-1 --config pipeline
//   npx tsx bench/run.ts --out runs/bench-2 --config pipeline --sites storefront --tasks smoke --max-usd-total 1
//
// A configuration is an engine and, after a colon, the model settings it runs with:
//   pipeline                       the engine as it is, with its default models
//   pipeline:execute=claude-sonnet-5-5,discover=claude-sonnet-5-5
// The sweep stops starting cases once the engines' reported cost passes --max-usd-total.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import type { TaskKind } from "./contract.ts";
import { pipelineEngine, type Engine } from "./engines/pipeline.ts";
import { modelJudge, type JudgeCall, type JudgeSpend } from "./judge.ts";
import { measure } from "./measure.ts";
import { renderScorecard, scoreCase, SILENT, summarise, type CaseResult } from "./score.ts";
import { startBench } from "./server.ts";
import { loadSites } from "./sites.ts";
import { casesOf, promptOf, type Case } from "./tasks.ts";

export type Config = { label: string; engine: Engine; env: Record<string, string> };

const ENGINES: Record<string, Engine> = { pipeline: pipelineEngine };

/** "pipeline:execute=claude-sonnet-5-5" as an engine and the variables that choose its models. */
export function configOf(text: string): Config {
  const [name = "", settings = ""] = text.split(":");
  const engine = ENGINES[name];
  if (!engine) throw new Error(`No engine "${name}". There is: ${Object.keys(ENGINES).join(", ")}.`);
  const env: Record<string, string> = {};
  for (const setting of settings.split(",").filter(Boolean)) {
    const [key = "", value = ""] = setting.split("=");
    if (!/^[a-z]+$/.test(key) || !/^[A-Za-z0-9._-]+$/.test(value)) throw new Error(`"${setting}" is not a model setting (stage=model, or model=model for every stage).`);
    env[key === "model" ? "RELEASEPROOF_MODEL" : key === "effort" ? "RELEASEPROOF_EFFORT" : `RELEASEPROOF_MODEL_${key.toUpperCase()}`] = value;
  }
  return { label: text, engine, env };
}

export type SweepOptions = {
  out: string;
  configs: Config[];
  cases: Case[];
  judge: JudgeCall;
  maxUsd: number;
  maxMinutes: number;
  maxUsdTotal: number;
  concurrency: number;
  log?: (line: string) => void;
};

export async function sweep(options: SweepOptions): Promise<CaseResult[]> {
  const bench = await startBench();
  const results: CaseResult[] = [];
  let spent = 0;
  const queue = options.configs.flatMap((config) => options.cases.map((of) => ({ config, of })));
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { config, of } = next;
      const name = `${config.label.replace(/[^A-Za-z0-9]+/g, "-")}/${of.site.id}-${of.variant}-${of.task}`;
      if (spent >= options.maxUsdTotal) { options.log?.(`skipped ${name}: the sweep's cost limit is reached`); continue; }
      const mount = bench.mount(of.site, of.variant);
      const dir = path.join(options.out, name);
      await mkdir(dir, { recursive: true });
      options.log?.(`start ${name}`);
      const run = await config.engine({ url: mount.url, prompt: promptOf(of.site, of.task), dir, maxUsd: options.maxUsd, maxMinutes: options.maxMinutes, env: config.env }).catch((error: unknown) => ({ report: "", seconds: 0, usd: null, modelCalls: null, steps: 0, malformedSteps: 0, safeguardStops: 0, timings: [], error: `The engine could not be started: ${(error as Error).message.slice(0, 200)}` }));
      spent += run.usd ?? 0;
      const measured = measure(of.site, mount.seen);
      const judged = run.report ? await options.judge({ site: of.site, variant: of.variant, task: of.task, report: run.report }).catch((error: unknown) => { options.log?.(`judge failed for ${name}: ${(error as Error).message.slice(0, 200)}`); return null; }) : null;
      const score = scoreCase(of.site, of.variant, of.task, judged ?? SILENT, measured);
      const result: CaseResult = { site: of.site.id, variant: of.variant, task: of.task, config: config.label, run, judged, measured, score };
      await writeFile(path.join(dir, "case.json"), JSON.stringify({ ...result, seen: mount.seen }, null, 2));
      results.push(result);
      options.log?.(`done  ${name}: ${Math.round(run.seconds)}s, ${run.usd === null ? "cost not reported" : `$${run.usd.toFixed(2)}`}${run.error ? `, ${run.error}` : ""}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency) }, worker));
  await bench.close();
  // In the order the sweep was set out, whatever order the cases finished in.
  const order = (result: CaseResult) => options.configs.findIndex((config) => config.label === result.config) * 1000 + options.cases.findIndex((of) => of.site.id === result.site && of.variant === result.variant && of.task === result.task);
  return results.sort((a, b) => order(a) - order(b));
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
      "max-usd-total": { type: "string", default: "5" },
      concurrency: { type: "string", default: "2" },
    },
  });
  if (!values.out) { console.error("Give --out <directory>."); process.exit(2); }
  const wanted = values.sites!.split(",");
  const sites = (await loadSites()).filter((site) => wanted.includes("all") || wanted.includes(site.id));
  const tasks = values.tasks!.split(",") as TaskKind[];
  const cases = casesOf(sites, tasks, values.interaction === "all" ? "all" : "half");
  const configs = (values.config ?? ["pipeline"]).map(configOf);
  const spend: JudgeSpend = { calls: 0, inputTokens: 0, outputTokens: 0 };
  await mkdir(values.out, { recursive: true });
  const results = await sweep({
    out: values.out,
    configs,
    cases,
    judge: modelJudge({ model: values["judge-model"]!, spend }),
    maxUsd: Number(values["max-usd"]),
    maxMinutes: Number(values["max-minutes"]),
    maxUsdTotal: Number(values["max-usd-total"]),
    concurrency: Number(values.concurrency),
    log: (line) => console.log(line),
  });
  const notes = [
    `Sites: ${sites.map((site) => site.id).join(", ")}. Cases per configuration: ${cases.length}. Limits per case: $${values["max-usd"]}, ${values["max-minutes"]} minutes.`,
    `Judge: ${values["judge-model"]}, ${spend.calls} calls, ${spend.inputTokens} tokens in, ${spend.outputTokens} out (not in the costs below).`,
  ];
  await writeFile(path.join(values.out, "results.json"), JSON.stringify({ summaries: summarise(results), judge: { model: values["judge-model"], ...spend }, results }, null, 2));
  const card = renderScorecard(results, notes);
  await writeFile(path.join(values.out, "scorecard.md"), card);
  console.log(`\n${card}`);
}
