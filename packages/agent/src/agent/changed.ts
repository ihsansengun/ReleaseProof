// What a functional test changed on the website, as the safeguards' own record has it: which made-up accounts the
// website was given, which forms were sent, and what else the agent's actions had a page send. Each with its step and
// with how the website took it, and never a value that was typed. A request is known by its method and path alone.
//
// That the website answered says that it was reached, never that it did what was asked: that is for the agent to look at.
import { namesDoing, TO_DO_FIELD, WRITE_LIMITS, type ActionWrite, type Created } from "../execute/safeguards.ts";

/** How the website took something: it answered, it answered with an error, or no answer was seen, and it may have arrived all the same. */
export type Taken = "answered" | "error" | "tried";
export type SentRequest = { method: string; path?: string; status?: number };

export type Changed = {
  /** The made-up accounts the website was given, each by the placeholder of its address, or as one it knows by a user name alone, at the step that sent it first. */
  accounts: { address: string; step: number; taken: Taken }[];
  /** The forms that were sent, one for each action that sent one, whatever number of requests it made (`requests`). */
  forms: { step: number; page?: string; requests: SentRequest[]; taken: Taken }[];
  /** What else an action of the agent had the page send, such as a basket that a script fills. */
  others: (SentRequest & { step: number; taken: Taken })[];
  /** What the website's pages sent by themselves, tied to no step, and how often each. */
  byPage: { method: string; path?: string; times: number }[];
  /** Why it is not known that nothing else was changed (`NOT_KNOWN`). Absent where nothing speaks against it. */
  notKnown?: NotKnown[];
};

/** What a test may have met that can change something and that its record does not hold. */
export const NOT_KNOWN = {
  "address that acts": "An address was asked for whose own words say that it does something, such as adding to a basket. What it did is not recorded.",
  "form as an address": "A form that does not read as a search was sent as an address (with GET). What it did is not recorded.",
  "live connection": "A page held a live connection to the website open. What went over it is not recorded.",
} as const;
export type NotKnown = keyof typeof NOT_KNOWN;

/** Words for a doing that an address may carry, beside those the instructions' limits know. */
const DOINGS: ReadonlySet<string> = new Set(
  "add like unlike dislike follow unfollow vote upvote downvote subscribe unsubscribe join leave buy reserve claim redeem accept approve decline reject confirm activate deactivate enable disable toggle save update submit send publish favorite favourite bookmark pin unpin enroll react increment decrement increase decrease create insert archive restore reset".split(" "),
);
/**
 * Whether an address says that asking for it does something ("/add/12"). `opened`: as a page, and there a word that
 * stands alone most often only shows a form ("/submit"). For the report, which then does not say that nothing was done.
 */
export function doesSomething(address: string, opened: boolean): boolean {
  const named = namesDoing(address, DOINGS);
  if (named === "of one thing" || (named === "alone" && !opened)) return true;
  return [...new URL(address).searchParams].some(([key, value]) => TO_DO_FIELD.test(key) && DOINGS.has(value.split(/[-_ ]/)[0]!.toLowerCase()));
}

/** Whether a write was set off by an action of the agent, and not sent by a page by itself. */
const byAction = ({ sentBy }: ActionWrite): boolean => sentBy === undefined;
const takenOf = (requests: readonly { status?: number }[]): Taken =>
  requests.length === 0 || requests.some(({ status }) => status === undefined) ? "tried" : requests.some(({ status }) => status! >= 400) ? "error" : "answered";
const requestOf = ({ method, path, status }: SentRequest): SentRequest => ({ method, ...(path === undefined ? {} : { path }), ...(status === undefined ? {} : { status }) });

/** What a test changed, out of what its safeguards recorded. */
export function changedOf(created: Created, notKnown: ReadonlySet<NotKnown>): Changed {
  const byPage = new Map<string, Changed["byPage"][number]>();
  for (const { method, path, sentBy } of created.writes) {
    if (sentBy === undefined) continue;
    const known = byPage.get(`${method} ${path}`);
    if (known) known.times += 1;
    else byPage.set(`${method} ${path}`, { method, ...(path === undefined ? {} : { path }), times: 1 });
  }
  return {
    accounts: created.accounts.map(({ address, step, read }) => ({ address, step, taken: takenOf(read ? [read] : [...created.submissions.filter((one) => one.step === step).flatMap(({ requests }) => requests), ...created.writes.filter((one) => one.step === step)]) })),
    forms: created.submissions.map(({ step, page, requests }) => ({ step, ...(page === undefined ? {} : { page }), requests: requests.map(requestOf), taken: takenOf(requests) })),
    others: created.writes.filter(byAction).map((write) => ({ step: write.step, ...requestOf(write), taken: takenOf([write]) })),
    byPage: [...byPage.values()],
    ...(notKnown.size > 0 ? { notKnown: [...notKnown] } : {}),
  };
}

/** Whether something the agent's actions sent has no answer yet. */
export const unanswered = (created: Created): boolean => [...created.submissions.flatMap(({ requests }) => requests), ...created.writes.filter(byAction)].some(({ status }) => status === undefined);

/** Whether the website was sent nothing that could change it, by an action or by a page of its own, and nothing speaks against that. */
export const changedNothing = (changed: Changed): boolean => changed.accounts.length + changed.forms.length + changed.others.length + changed.byPage.length === 0 && changed.notKnown === undefined;

const MAY_HAVE = "the website may have taken it all the same, so look at what the website shows before you send it again";

/** Tells the agent what its actions sent the website, and how that was taken: each once, and once more when an answer came late. */
export class SentNotes {
  private readonly told = new Map<object, number | undefined>();

  constructor(private readonly created: Created) {}

  /** What it has not been told of yet, in words. `quoted`: how a path of the website's is put. */
  news(quoted: (path: string) => string): string | undefined {
    const sent = [...this.created.submissions.flatMap(({ requests }) => requests.map((request) => ({ request, form: true }))), ...this.created.writes.filter(byAction).map((request) => ({ request, form: false }))];
    const fresh: string[] = [];
    const late: string[] = [];
    for (const { request, form } of sent) {
      const { method, path, status } = request;
      if (this.told.has(request) && (this.told.get(request) !== undefined || status === undefined)) continue;
      const named = `${method} ${quoted(path ?? "")}`;
      const answer = status === undefined ? `to which no answer was seen yet: ${MAY_HAVE}` : status >= 400 ? `answered with an error (${status}): ${MAY_HAVE}` : `answered with ${status}`;
      (this.told.has(request) ? late : fresh).push(this.told.has(request) ? `${named}, ${answer}` : `${form ? "a form, " : ""}${named}, ${answer}`);
      this.told.set(request, status);
    }
    if (fresh.length + late.length === 0) return undefined;
    const left = Math.max(0, WRITE_LIMITS.submissions - this.created.submissions.length - this.created.writes.filter(byAction).length);
    return [
      fresh.length > 0 ? `Sent to the website since you were last told: ${fresh.join("; ")}.` : "",
      late.length > 0 ? `The website has now answered what it had not: ${late.join("; ")}.` : "",
      `${left} of the ${WRITE_LIMITS.submissions} forms and other changes this test may send ${left === 1 ? "is" : "are"} left.`,
    ].filter(Boolean).join(" ");
  }
}
