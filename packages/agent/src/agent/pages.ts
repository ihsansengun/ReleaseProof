// On how many pages of the website code measured what an answer may rest on, for the report: numbers alone.
//
// An agent that looked at some pages may answer for all of them. Code knows which pages the window was on, and where it
// measured what. No answer changes because of this, no number is asked of the agent, and no address leaves this file.
import { addressKept, MOST_OPENED } from "./browser.ts";
import type { Off } from "./told.ts";

/** What code measures: the pictures that did load, what moved by itself, and the answers to presses and keys. */
export const THINGS = ["pictures", "movement", "presses"] as const;
export type Thing = (typeof THINGS)[number];
/** Of a device of the test, by its id: how many pages the window was on, and on how many of these each was measured, with all that was found there told to the agent. */
export type PagesMeasured = { device: string; opened: number } & Record<Thing, number>;
/** What one look measured. `presses`: how many the browser counted since the page was opened. `elsewhere`: its address is another than it was opened at, without a new load. */
export type Measurement = { pictures: boolean; movement: boolean; presses: number; elsewhere: boolean };
/** A page: what was measured there, and what was found, by kind and id (`Off`). */
type Page = { measured: Set<Thing>; found: Map<string, Thing> };
/** The kinds of what is off that are not of pictures. */
const OF: Record<string, Thing> = { moved: "movement", pressed: "presses" };

export class Pages {
  private readonly devices = new Map<string, Map<string, Page>>();
  private last: { document: string; page: Page; presses: number } | undefined;

  /** The window came to a page of the website. One more is kept than is counted, and says that there were too many. */
  on(device: string, address: string): Page {
    const pages = this.devices.get(device) ?? new Map<string, Page>();
    this.devices.set(device, pages);
    const key = addressKept(new URL(address));
    const page = pages.get(key) ?? { measured: new Set(), found: new Map() };
    if (pages.size <= MOST_OPENED) pages.set(key, page);
    return page;
  }

  /** A page was measured. `document`: the same for as long as no page is loaded anew. */
  looked(device: string, address: string, document: string, { pictures, movement, presses, elsewhere }: Measurement, off: readonly Off[]): void {
    const page = this.on(device, address);
    // A press since the last look was made where the window was then. One before the first look was made here, unless the page was at another address since it was opened.
    const last = this.last?.document === document ? this.last : { page: elsewhere ? undefined : page, presses: 0 };
    const pressed = presses > last.presses ? last.page : undefined;
    this.last = { document, page, presses };
    if (pictures) page.measured.add("pictures");
    if (movement) page.measured.add("movement");
    pressed?.measured.add("presses");
    for (const { kind, ids } of off) for (const id of ids) ((kind === "pressed" && pressed) || page).found.set(`${kind} ${id}`, OF[kind] ?? "pictures");
  }

  /** `told`: whether the agent was told of something that was found, by its kind and id. A device with too many pages is left out. */
  counts(told: (found: string) => boolean): PagesMeasured[] {
    const counted = (pages: readonly Page[], thing: Thing) => pages.filter(({ measured, found }) => measured.has(thing) && [...found].every(([one, of]) => of !== thing || told(one))).length;
    return [...this.devices].flatMap(([device, kept]) => {
      const pages = [...kept.values()];
      return pages.length > MOST_OPENED ? [] : [{ device, opened: pages.length, pictures: counted(pages, "pictures"), movement: counted(pages, "movement"), presses: counted(pages, "presses") }];
    });
  }
}
