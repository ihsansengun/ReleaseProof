// The views a test takes of its window: what the window showed at one moment, where it was, and at which step. The three
// are taken together and stay together, so that a finding is given all of one view or none of it.

/** A view of the window, by the number the agent is told (`[View 7.]`). */
export type View = {
  readonly number: number;
  /** Where the window was, as a record keeps it (`AgentBrowser.where`). */
  readonly where: string;
  /** The last step that had shown the window when the view was taken. */
  readonly step: number;
  /** Which of the test's browser sessions it is of, counted from 1. */
  readonly session: number;
  /** What the window was of: the device that session was opened on, by its id (`Device`). */
  readonly device: string;
  /** The window as it was, with every secret known by then covered. Absent when no picture could be taken that is sure to be of this page, and once it was let go. */
  picture?: Buffer;
};

/** What the pictures of a test's views may take of memory together, in bytes: about two hundred windows of an ordinary site. */
export const MOST_BYTES = 30_000_000;

/** A view's number as the agent may write it: 7, "7", "View 7" or "[View 7.]". */
const AS_WRITTEN = /^\s*\[?\s*(?:view\s*)?(\d{1,6})\s*\.?\s*\]?\s*$/i;

export class Views {
  private readonly all: View[] = [];
  private bytes = 0;

  constructor(private readonly most = MOST_BYTES) {}

  /** Keeps a view under the next number. Past the limit on memory the oldest pictures are let go, and their views stay without. */
  add(view: Omit<View, "number">): View {
    const kept: View = { ...view, number: this.all.length + 1 };
    this.all.push(kept);
    this.bytes += kept.picture?.length ?? 0;
    for (const one of this.all) {
      if (this.bytes <= this.most) break;
      this.letGo(one);
    }
    return kept;
  }

  /**
   * Lets go of every picture taken so far. Called as the run learns what a field that holds a secret holds: a page
   * pictured earlier may have shown the same value as text, uncovered, and nobody can say now where in the picture.
   */
  forgetPictures(): void {
    for (const one of this.all) this.letGo(one);
  }

  /** The view the agent names. Undefined for anything that is no number of a view: what the agent writes never fails. */
  named(given: unknown): View | undefined {
    const written = typeof given === "number" ? String(given) : typeof given === "string" ? given.slice(0, 40) : "";
    const number = AS_WRITTEN.exec(written)?.[1];
    return number === undefined ? undefined : this.all[Number(number) - 1];
  }

  /** The last view taken so far. */
  latest(): View | undefined {
    return this.all.at(-1);
  }

  private letGo(view: View): void {
    this.bytes -= view.picture?.length ?? 0;
    delete view.picture;
  }
}
