// A proposer that asks a model: what it sends, how it asks, and how much it may spend. NOT ASKED BY ANYTHING YET.
//
// `draftChecks` refuses every proposer that costs money to ask (propose.ts: "Nothing here asks a proposer that
// costs money: that is a decision of its own, taken elsewhere, by a person"), and the command line offers no
// model proposer. So nothing in the engine calls this. It is here so that, once the owner approves a paid call
// (the exact model, command, target and limits), what is asked and what it may cost are already written down and
// tested against a stand-in for the model API, and the approval is of this code and nothing else.
//
// What a model is given: the lines of the approved criteria text, and the page inventory with the fields of a
// secret kind left out. An inventory holds the words drawn near an element with every digit masked, never a value a
// page shows: the model sees no number but those of the criteria text. What it is asked for: the reply any proposer
// gives (propose.ts, PROPOSER_REPLY_SHAPE), judged entry by entry by the engine's own rules like any other reply.
// A value of a condition that only the model states is never a proposal (it waits for a person). Nothing a model
// says is approved: every check is approved, or not, by a person.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { Budget, BudgetExceeded } from "../budget.ts";
import { describeApiError } from "../drivers/driver.ts";
import { criteriaLines, PROPOSER_REPLY_SHAPE, type DraftInput, type Proposer, type Rejected } from "./propose.ts";

/** At most this much output for one call: a reply for a few lines is far shorter. */
export const MODEL_PROPOSER_MAX_OUTPUT_TOKENS = 8_000;
/** How long one call may take, with the client's own retries of overload and lost connections. */
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 2;

export const MODEL_PROPOSER_INSTRUCTIONS = `You draft checks for a release-verification engine. You are given the lines of an approved criteria text and an inventory of the pages of a web application: for each page, its path and title, and the elements it shows that can be read, each with a locator, a kind and the words drawn near it (every digit in them is masked as #).

For each line that states a number a page should show, propose one check:
- "line": the line's number. "number": which number of that line is the expected value, counted from 1 (leave it out where the line states one).
- "observation": the page's path and the locator of the ONE listed element that shows that value, exactly as the inventory lists it.
- "steps": what must be seen first, on the way. A check must see at least one stated value before it reads: a "see" step reads another listed element of the same page, and its "value" says where the value it must show comes from: {"from":"line","line":<another line>,"number":<which number of it>} when another line of the criteria text states it, or {"from":"quote","number":n} when the checked line itself states it. Do not give a value of your own ({"from":"literal"}) unless no line states one: such a check is not proposed, it waits for a person to state the value.
- "setup": {"kind":"fresh-browser"}. "id": a short name of letters, digits, "-" and "_". "rationale": one or two sentences on why that element, in plain words.

Do not propose anything that types, presses or opens anything ("fill", "act", "open" steps): those need a person's approval of a journey.
Never invent a value: the only values are the numbers the criteria lines state. Never choose an element the inventory does not list.
For a line you cannot propose a check for, say so in "notProposed", with "reason" one of: "no-number", "not-an-equality", "no-element", "ambiguous-element", "unsupported-step", "no-condition-value", and a short "note".
Answer with the JSON object only.`;

/** What one call is given: the lines of the criteria text and the inventory, with every field of a secret kind left out. */
export function modelInputOf(input: DraftInput): string {
  const lines = criteriaLines(input.criteria).map((line) => ({ line: line.line, text: line.text }));
  const pages = input.inventory.pages
    .filter((page) => page.notTaken === undefined)
    .map((page) => ({ path: page.path, title: page.title, elements: page.elements.filter((element) => !element.secretField).map(({ locator, kind, nearbyText }) => ({ locator, kind, nearbyText })) }));
  return JSON.stringify({ criteriaLines: lines, pages });
}

function repairInputOf(input: DraftInput, rejected: readonly Rejected[]): string {
  return JSON.stringify({ ...(JSON.parse(modelInputOf(input)) as object), notKept: rejected.map(({ id, line, reasons }) => ({ id, line, reasons })) });
}

/** What asks the model: one call, with its instructions and its input, giving back the reply as read, or nothing. */
export interface Asker {
  readonly model: string;
  ask(instructions: string, input: string): Promise<unknown>;
}

/**
 * Asks the model API, within a budget: before the call, its worst case (the prompt generously counted, all of it
 * billed as a cache write, and the whole output allowance used) must fit what is left; after it, what was billed
 * is charged. Nothing of the request or the reply is logged. One call at a time: the budget is checked before
 * each, so calls are never made side by side.
 */
export class ApiAsker implements Asker {
  private readonly client: Anthropic;
  private busy = false;

  constructor(
    readonly model: string,
    private readonly budget: Budget,
    options: { apiKey?: string; client?: { baseURL: string; apiKey: string } } = {},
  ) {
    this.client = new Anthropic({ timeout: REQUEST_TIMEOUT_MS, maxRetries: MAX_RETRIES, ...(options.apiKey ? { apiKey: options.apiKey } : {}), ...options.client });
  }

  async ask(instructions: string, input: string): Promise<unknown> {
    if (this.busy) throw new BudgetExceeded("a second call was asked for while one was being made");
    // Three characters a token, generously; and the cut-off output allowance is never raised to fit.
    const promptTokens = Math.ceil((instructions.length + input.length) / 3);
    const worst = Budget.worstCase(this.model, promptTokens, MODEL_PROPOSER_MAX_OUTPUT_TOKENS);
    const refused = this.budget.refuses(worst);
    if (refused) throw new BudgetExceeded(refused);
    this.busy = true;
    try {
      const response = await this.client.messages
        .create({ model: this.model, max_tokens: MODEL_PROPOSER_MAX_OUTPUT_TOKENS, system: instructions, messages: [{ role: "user", content: input }], output_config: { format: zodOutputFormat(PROPOSER_REPLY_SHAPE) } })
        .catch((error: unknown) => {
          this.budget.noteError(describeApiError(error));
          throw error;
        });
      this.budget.record(response.usage, response.model);
      if (response.stop_reason !== "end_turn") return undefined;
      const text = response.content.find((block) => block.type === "text")?.text ?? "";
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return undefined;
      }
    } finally {
      this.busy = false;
    }
  }
}

/**
 * The model as a proposer. It COSTS MONEY to ask (`paid: true`), so `draftChecks` refuses it as things stand. Its
 * reply is handed back as read: the engine judges every entry of it, as it judges any proposer's.
 */
export class ModelProposer implements Proposer {
  readonly kind = "model" as const;
  readonly paid = true as const;
  readonly label: string;

  constructor(private readonly asker: Asker) {
    this.label = `a model (${asker.model}), asked once, and once more to repair what was not kept`;
  }

  propose(input: DraftInput): Promise<unknown> {
    return this.asker.ask(MODEL_PROPOSER_INSTRUCTIONS, modelInputOf(input));
  }

  repair(input: DraftInput, rejected: readonly Rejected[]): Promise<unknown> {
    return this.asker.ask(`${MODEL_PROPOSER_INSTRUCTIONS}\n\nThis is the one repair: "notKept" lists checks of your earlier reply that the engine did not keep, with its reasons. Answer for those only.`, repairInputOf(input, rejected));
  }
}
