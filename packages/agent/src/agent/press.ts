// A press is made on what was checked, and on nothing else. The checks of a step read the page, and the press comes
// after them: a page may change in between, and while the press is on its way. So the press itself is judged in the page,
// by a script that is there before the page's own and hears every press before the page does. It reads what the press is
// about to land on with the safeguards' own reading (`READ_CONTROL`), in the same instant: no script of the page runs
// between that look and what the page then does. What reads as it did when the safeguards let the step through goes on.
// Anything else is stopped there: the page never hears of it, and the agent is told what it was.
//
// It is shut unless a step has opened it, for that step's press alone. So a press on a page that has opened meanwhile,
// or in a frame nobody looked at, is stopped as well.
import { randomBytes } from "node:crypto";
import { selectors, type BrowserContext, type CDPSession, type ElementHandle, type Frame, type Page } from "playwright";
import { ALARMS, DELETED_THINGS, READ_CONTROL, type ControlFacts } from "../execute/safeguards.ts";

/**
 * The world of script the engine has for itself in every document: it sees the page, and the page does not see it. The
 * gate runs in it, and is spoken to from outside the page's own world as well (`VOICE`).
 */
export const OWN_WORLD = "releaseproof";

/** What an address says that buys, pays, takes away or asks for something to be done: the name or the value of what it asks for ("?remove=12", "?do=confirm"), or a part of its path. */
export const ACTS = /order|buy|purchas|pay|check-?out|cart|basket|subscri|delet|remov|cancel|confirm|submit|action|(^|&)(do|op|cmd|act)=/i;

/** What a place is named where the things let go of there are thrown away ("Recycle bin", "Bin (3)", "Deleted items"), or what it says of that ("Move to the bin"): the whole of a line, or the sign of a wastebasket. */
const BINS = new RegExp(String.raw`^[^\p{L}]*((drag|drop|pull|push|move|put|slide|swipe|throw|release|let\s+go)\b.*\b(in|into|on|onto|over|to)\s+)?((the|your|my)\s+)?(((recycl(e|ing)|waste|rubbish|trash|garbage|litter|dust|refuse)[\s-]*)?bins?|(rubbish|trash|garbage|litter)([\s-]*(can|basket)s?)?|waste[\s-]*(paper[\s-]*)?baskets?|${DELETED_THINGS}|throw\s+(it\s+|them\s+)?away)[^\p{L}]*$|\u{1F5D1}`, "iu");

/**
 * A line that holds no more than what a page promises of a plan: "Cancel any time", by itself or beside a price and other promises of
 * that kind ("No contract. 9.99 a month, cancel any time"). Any other word in it, or an arrow, and it is no such line.
 */
const PROMISE = new RegExp(String.raw`^SEP*((cancel\s+(at\s+)?any\s?time|(with\s+)?no\s+(long[\s-]?term\s+)?(contracts?|commitments?|obligations?|(hidden\s+)?(fees|costs)|strings\s+attached|questions\s+asked)|free\s+(returns?|delivery|trial|for\s+\d+\s+(days?|weeks?|months?))|\d+\s+(days?|weeks?|months?)\s+free|((only|just|from|then)\s+)?(\p{Sc}\s?)?\d+([.,]\d+)*(?![.,]?\d)(\s?\p{Sc})?(\s?(a|per|\/)\s?(day|week|month|year))?)(SEP+|$))+$`.replaceAll("SEP", String.raw`[\s.,;!*()|\u00b7\u2022\u2713\u2714\u2605\u2606\u2013\u2014-]`), "iu");

/**
 * The gate. Runs in the engine's own world of every document, before any script of the page. It listens at the window, on
 * the way down, where nothing of the page can come before it. `channel` names the events the run speaks to it by
 * (`VOICE`), and `bell` those the page's own world tells it by (`doorbell`).
 */
const gate = (channel: string, bell: string): string => `(() => {
  const channel = ${JSON.stringify(channel)}, bell = ${JSON.stringify(bell)};
  const read = (el, pressed, hands = true) => {
    const ownWords = true;
    ${READ_CONTROL}
    return { facts, within, part: pressable || el, holds, holder, controls, seenOn, small: (node) => !wholePage(node) && small(node) };
  };
  const alarms = ${ALARMS};
  const among = (some, all) => some.every((one) => all.includes(one));
  // What the browser does of itself once it is pressed: whether it sends a form, how and where to, or where it leads. What
  // follows the "?" of an address is no part of where a form is sent with GET. A link to a place on the page itself ("#more")
  // is held to that place alone (\`here\`): the page may give itself another address meanwhile, and the link asks for nothing.
  const leading = (submits, method, address) => {
    const to = submits && method === "get" ? address.split(/[?#]/)[0] : address;
    const [page, place] = submits || to === null ? [] : to.split(/(?=#)/);
    return { submits, method, to, here: place !== undefined && page === location.href.split("#")[0] ? place : null };
  };
  const leadsOf = ({ submits, method, action, href }) => leading(submits, method, submits ? action : href);
  // A link may take a note along as it is pressed, as sites do to count what leads where: it is the same page, asked for all it was asked
  // for before, and nothing of what is added acts.
  const noted = (now, was) => {
    if (!URL.canParse(now) || !URL.canParse(was)) return false;
    const [one, other] = [new URL(now), new URL(was)];
    const asked = [one, other].map((address) => Array.from(address.searchParams, ([name, value]) => name + "=" + value));
    return one.origin === other.origin && one.pathname === other.pathname && one.hash === other.hash && among(asked[1], asked[0]) && !${ACTS}.test(asked[0].filter((part) => !asked[1].includes(part)).join("&"));
  };
  const alike = (now, was) => now.submits === was.submits && now.method === was.method && (now.to === was.to || (now.here !== null && now.here === was.here) || (!now.submits && now.to !== null && was.to !== null && noted(now.to, was.to)));
  const summed = (facts) => ({ leads: leadsOf(facts), name: facts.name, alarms: alarms(facts) });
  const named = (node) => ["aria-label", "title", "alt"].map((name) => node.getAttribute(name) || "");
  /**
   * Whether a place is named as one where things are thrown away: by its own words, by those of the nearest part of the
   * page around it that has any, or by the heading of a part around that. The folder beside such a place is another place.
   */
  const throws = (place) => {
    const { facts, holder, seenOn, small } = read(place, false);
    const said = (lines) => lines.filter((line) => /[^\\s]/.test(line));
    let lines = said(facts.said.own);
    if (lines.some((line) => ${BINS}.test(line))) return true;
    for (let node = place; node && small(node); node = holder(node)) {
      const seen = said([...named(node), ...seenOn(node)]);
      if ((lines.length > 0 ? seen.slice(0, 1) : seen).some((line) => ${BINS}.test(line))) return true;
      if (lines.length === 0) lines = seen;
    }
    return false;
  };
  const look = (el, pressed, hands) => { const { facts, ...where } = read(el, pressed, hands); return { el, ...where, ...summed(facts), said: facts.said, also: facts.also }; };

  // What the step under way was let through on, what of its press was stopped, and what is in the components that show
  // nothing of themselves: an event names only the component.
  let step = null, stopped = null, clicks = 0, heard = false, watching = null, again = null, led = null, last = null;
  const closed = new WeakMap();
  // Whether this document heard a drag begin that was stopped before it heard the end: it may hold what was drawn for as long as it is there.
  let holding = false;
  const FRAMES = "iframe, frame, fencedframe, object, embed";

  /** Which of the things the step was let through on something still reads as, if any. \`anywhere\`: wherever it leads by now. */
  const fits = (now, anywhere = false) => step === null ? undefined : step.allowed.find((was) => {
    if (!among(now.alarms.own, was.alarms.own) || !among(now.alarms.around, [...was.alarms.around, ...was.alarms.own]) || !among(now.alarms.form, was.alarms.form)) return false;
    // What holds the control hears a press of it as well: where the page keeps the rest of the press for that part, it is no more.
    if (was.within && !now.within && now.holds(now.el, was.within)) return now.leads.to === null;
    if (!anywhere && !alike(now.leads, was.leads)) return false;
    // Another that reads the same is what was checked, drawn anew. The same one may have other words by now: they were just held to the rules.
    if (now.name !== "" && now.name === was.name) return true;
    if (now.within || was.within) return now.within === was.within;
    const label = now.el.closest("label");
    return now.holds(now.part, was.part) || now.holds(was.part, now.part) || (label !== null && label.control === was.el);
  });
  /**
   * Which of these lines say that something is done where they stand. A promise of the page (\`PROMISE\`) says no such thing, unless
   * a line there asks for something to be slid or dropped (\`beside\`: all that is written there): then it may be what that does.
   */
  const deeds = (lines, beside = lines) => {
    const asked = beside.some((line) => /\\b(slid(e|ing)|swip(e|ing)|drag|pull|push|drop|release|let\\s+go)\\b/i.test(line));
    return alarms({ said: { own: lines.filter((line) => asked || !${PROMISE}.test(line)), around: [] } }).own;
  };
  const written = (now) => [...now.said.own, ...now.said.around];
  const quiet = (now) => deeds(written(now)).length + now.alarms.form.length === 0;

  const takesText = (el) => el instanceof Element && (el.isContentEditable || el.matches("textarea, input:not([type=button], [type=submit], [type=reset], [type=image], [type=checkbox], [type=radio], [type=range], [type=color], [type=file])"));
  /** The innermost element an event is about to land on, also inside a component that shows nothing of itself. */
  const landing = (event) => {
    let on = event.composedPath()[0];
    if (!(on instanceof Element)) on = document.documentElement;
    const placed = event instanceof MouseEvent && (event.detail > 0 || event.clientX !== 0 || event.clientY !== 0);
    for (let depth = 0; depth < 20; depth++) {
      const inside = closed.get(on) || on.shadowRoot;
      const inner = inside && (placed ? inside.elementFromPoint(event.clientX, event.clientY) : inside.activeElement);
      if (!inner || inner === on || !inside.contains(inner)) break;
      on = inner;
    }
    return on;
  };
  /** All that lies at a place in the page, from the top, also inside components. */
  const lying = (root, place, depth = 0) => root.elementsFromPoint(...place).filter((one) => root.contains(one)).flatMap((one) => {
    const inside = depth < 20 && (closed.get(one) || one.shadowRoot);
    return [...(inside ? lying(inside, place, depth + 1) : []), one];
  });
  /** What a part of the page says that it does by its own names alone, whatever is in it. */
  const ofItself = (node) => deeds(named(node));
  /**
   * The rows or cards that are of one kind with what is drawn, where that has a picture of its own that says that it
   * deletes: such a picture speaks of the one thing it is on, and names no place. With each, what the picture of what is
   * drawn says. Told by how the page marks them, before it hears of the drag.
   */
  const kindred = (drawn) => {
    const { small, holder } = read(drawn, false);
    let row = drawn, says = [];
    while (row && small(row) && (says = deeds(look(row, false, false).said.own)).length === 0) row = holder(row);
    if (says.length === 0) return new Map();
    // Which of two colours a row has, or which state it is in, makes it no other thing.
    const kindOf = (one) => (one.getAttribute("class") || "").split(/\\s+/).filter((word) => word && !/(^|[-_])(odd|even|alt|alternate|active|selected|current|checked|done|completed|focus(ed)?|hover(ed)?)$/i.test(word)).join(" ");
    const kind = kindOf(row);
    const beside = kind ? row.getRootNode().querySelectorAll(row.localName) : row.matches("li, tr") && row.parentElement ? row.parentElement.children : [];
    const like = Array.from(beside).filter((one) => one !== row && one.localName === row.localName && kindOf(one) === kind && one.hasAttribute("id") === row.hasAttribute("id"));
    return new Map(like.map((one) => [one, says]));
  };
  /**
   * Whether a picture or a note says of a place that it deletes, where the words that something is let go on do not: one
   * of the small parts of the page around them. A picture with a hand pointer of its own is a control in there, and says
   * nothing of the place, unless all the words beside it ask for something to be let go there. Around a row or a card of
   * one kind with what is drawn (\`kindred\`), only the names of those parts themselves count, not what the other rows have on them.
   */
  const pictured = (now) => {
    let row = false;
    const asks = now.said.own.some((line) => /\\b(here|drop|drag|let\\s+go|release)\\b/i.test(line));
    for (let node = now.holder(now.el), left = 3; node && now.small(node) && left > 0; node = now.holder(node), left--) {
      const alone = asks && now.seenOn(node).every((line) => now.said.own.includes(line));
      const says = row ? ofItself(node) : deeds(look(node, false, alone).said.own);
      if (says.length === 0) continue;
      if (alone || ofItself(node).length > 0 || !among(says, step?.kindred?.get(node) || [])) return true;
      row = true;
    }
    return false;
  };
  /** Whether something may be let go there, by the words of it and by what names it. */
  const harmless = (now) => quiet(now) && !throws(now.el) && !pictured(now);
  const corner = (one) => { const { left, top } = one.getBoundingClientRect(); return [left, top]; };
  const near = (one, other) => one.every((part, i) => Math.abs(part - other[i]) <= 1);
  /** What lies on top of something: at its middle, and near both of its ends. */
  const upon = (one) => {
    const { left, top, width, height } = one.getBoundingClientRect();
    return [0.1, 0.5, 0.9].map((part) => document.elementFromPoint(left + width * part, top + height / 2));
  };
  /**
   * Notes what lies where a drag is to end (\`step.to\`), and where each of it is: as the drag begins, before the page hears
   * of that. And which controls and words lie behind what is drawn (\`step.behind\`), as those of a row that is swept to
   * the side: in the same small part of the page, under something as wide as what holds them both, and with no other words
   * beside them that would make another thing of them, such as the next card of a pile.
   */
  const settle = () => {
    step.ground = new Map(lying(document, step.to).map((one) => [one, corner(one)]));
    const drawn = step.allowed[0].el;
    step.kindred ??= kindred(drawn);
    const { small, holder, holds, seenOn, controls } = read(drawn, false);
    const wide = (one) => one.getBoundingClientRect().width;
    const says = (one) => one.matches(controls) || Array.from(one.childNodes).some((node) => node.nodeType === 3 && /[^\\s]/.test(node.nodeValue));
    let part = null;
    for (let node = drawn; node && small(node); node = holder(node)) part = node;
    step.behind = Array.from(part ? part.querySelectorAll("*") : []).flatMap((one) => {
      if (holds(one, drawn) || !says(one)) return [];
      let front = drawn;
      for (let next = holder(front); next && !holds(next, one); next = holder(front)) front = next;
      const row = holder(front);
      let beside = one;
      while (holder(beside) !== row) beside = holder(beside);
      const own = seenOn(one);
      const hidden = !holds(front, one) && wide(front) >= 0.9 * wide(row) && seenOn(beside).every((line) => own.includes(line)) && upon(one).every((top) => holds(front, top));
      return hidden ? [{ one, front }] : [];
    });
  };
  /**
   * What a finger or a pointer is not to let go on, at the place it was drawn to. The place itself is judged, and not only
   * the element an event names: what lay there on top as the drag began, and is where it was then (\`step.ground\`), is held
   * to the rules, and so is each thing that lies over that by now. The words that stood on what is drawn, and around it,
   * count for nothing on that itself, nor on what has come there since (\`fits\`): what stood there all along is held to
   * its words whoever else had them. What lay behind what is drawn (\`step.behind\`) is held to its words as well, wherever
   * it lies, once it shows, and where the drag ends on what is drawn, still in its place: how far a row is swept is all that
   * many a page asks. The page of another frame is no place for it, and nor is one where nothing lies: that is outside this
   * page. A place that cannot be read, or that is not where the drag was to end, is none either, nor is any where nothing
   * was noted as the drag began.
   */
  const barred = (place) => {
    try {
      if (!near(place, step.to)) return { on: null, elsewhere: false };
      const there = lying(document, place);
      const stood = (one) => step.ground.has(one) && near(corner(one), step.ground.get(one));
      const ground = there.findIndex(stood);
      const on = (ground < 0 ? there : there.slice(0, ground + 1)).find((one) => {
        const now = look(one, false);
        return one.matches(FRAMES) || !(harmless(now) || ((!stood(one) || step.allowed.some((was) => now.holds(was.el, one))) && fits(now)));
      });
      const bare = on ? null : step.behind.find(({ one, front }) => {
        const now = look(one, false);
        return ((ground >= 0 && now.holds(front, there[ground])) || upon(one).some((top) => now.holds(one, top))) && !harmless(now);
      });
      if (bare) return { on: bare.one, elsewhere: false };
      return on || there.length === 0 ? { on: on ?? null, elsewhere: !on || on.matches(FRAMES) } : null;
    } catch (error) {
      return { on: null, elsewhere: false };
    }
  };
  const halt = (event) => { event.stopImmediatePropagation(); event.preventDefault(); };
  /** Whether the page has heard this step's drag begin, and not yet that it is over. */
  const drawing = () => !!step?.to && step.begun && !step.done;
  const cease = (what) => { stopped ??= { led: null, at: Date.now(), ...what }; holding ||= drawing(); };
  /** Where what was pressed led when it was let through, and whether a form is sent by it, then or now: told where nothing but that has changed. */
  const before = (was, now) => was ? { submits: was.submits || now.submits, to: was.to } : null;
  const stop = (event, on, kind = event.type, led = null) => { cease({ kind, on, led }); halt(event); };
  const forget = () => { if (watching) watching.disconnect(); watching = again = null; };
  /**
   * Once the page has heard of an event, the browser goes where the control leads by then, or sends its form where it is
   * sent by then. So that is looked at after each thing the page changes while it hears of it, wherever in the page: another
   * base for its addresses, or a button put into another form, is no change of the control. Nor is a new address of the
   * page itself, of which the page's own world tells (\`doorbell\`). \`leads\`: where it may.
   */
  const watch = (event, on, pressed, leads) => {
    forget();
    led = leads;
    again = () => {
      if (event.eventPhase === 0 || event.defaultPrevented) return forget();
      let was = null;
      try {
        const now = look(on, pressed);
        if (alike(now.leads, leads)) return;
        if (fits(now, true)) was = before(leads, now.leads);
      } catch (error) {}
      forget();
      stop(event, on, "leads", was);
    };
    watching = new MutationObserver(again);
    for (let root = on.getRootNode(); root; root = root instanceof ShadowRoot ? root.host.getRootNode() : null) watching.observe(root, { subtree: true, childList: true, attributes: true });
  };
  // Where the browser says itself that a press takes it somewhere, that is held to as well.
  navigation.addEventListener("navigate", (event) => {
    if (!event.userInitiated || !event.sourceElement || led === null || alike(leading(led.submits, led.method, event.destination.url), led)) return;
    stop(event, event.sourceElement, "leads", before(led, led));
  }, true);

  /** Whether a drag may not end where this event ends it: then the page does not hear of it. */
  const bars = (event) => {
    const bar = barred([event.clientX, event.clientY]);
    if (bar) { cease({ kind: event.type, ...bar }); halt(event); }
    return bar !== null;
  };
  /**
   * The browser tells of a drag once more after its end: that one it made itself is over, and that a pointer is no longer
   * kept for an element. The page hears neither where the drag was stopped. Where nothing was dropped, the first is the end.
   */
  const ended = (event) => {
    if (!event.isTrusted || (!step?.to && !holding)) return;
    if (stopped || holding) halt(event);
    else if (event.type === "dragend" && !step.dropped && !bars(event)) step.done = true;
  };
  /** Where the pointer is, the browser tells by itself as well. A page that may still hold something hears no more of it. */
  const moved = (event) => { if (event.isTrusted && holding) halt(event); };
  const judge = (event) => {
    if (!event.isTrusted) return;
    if (holding) return halt(event);
    const key = event.type.startsWith("key");
    // Any other key presses nothing by itself, and a space in a field is a space.
    if (key && event.key !== "Enter" && !(event.key === " " && !takesText(event.composedPath()[0]))) return;
    forget();
    if (stopped) return halt(event);
    let on = null;
    try {
      on = landing(event);
      const now = look(on, key);
      // Held to the rules alone: where a drag ends, which is no press, and what an arrow key chooses among several.
      const ends = !!step?.to && ["pointerup", "mouseup", "drop"].includes(event.type);
      const ruled = ends || (step?.keys && !key);
      const was = fits(now);
      if (!was && !(ruled && quiet(now))) {
        // These come after the press was made, on whatever is there by then: the page is not told, and there is nothing to say of it.
        const after = event.type === "dblclick" || (event.type === "keyup" && (event.key === "Enter" || step === null || !step.allowed.some((was) => was.el === on)));
        // One that begins once the page has heard of another is a part of the same step, and no longer the pointer coming to it.
        return after ? halt(event) : stop(event, on, heard && event.type === "pointerdown" ? "next" : event.type, before(fits(now, true)?.leads, now.leads));
      }
      if (ends && bars(event)) return;
      if (step.to && event.type === "pointerdown") { settle(); step.begun = true; step.done = step.finger = false; }
      if (event.type === "pointerup") step.risen = true;
      if (event.type === "drop") step.dropped = true;
      if (event.type === "drop" || event.type === "mouseup") step.done = true;
      heard = true;
      if (event.type === "click") clicks += 1;
      if (event.type === "click" || event.type === "keypress") watch(event, on, key, was && now.leads.to !== null ? was.leads : now.leads);
    } catch (error) {
      stop(event, on);
    }
  };
  /** A form that is sent by what was pressed, and not by the page of itself. */
  const sending = (event) => {
    if (!event.isTrusted || step === null) return;
    if (stopped) return halt(event);
    const by = event.submitter;
    const was = step.allowed.find((one) => one.leads.submits && (by === null ? one.el.form === event.target : one.within === by || one.el === by));
    if (was) watch(event, was.el, by === null, was.leads);
  };
  // Added again, a listener stays where it is. Where the page was written anew, which takes every listener away, it is the first again.
  const listen = () => {
    for (const kind of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu", "drop", "keydown", "keypress", "keyup"]) addEventListener(kind, judge, { capture: true, passive: false });
    for (const kind of ["dragend", "lostpointercapture"]) addEventListener(kind, ended, true);
    for (const by of ["pointer", "mouse"]) for (const how of ["over", "enter", "move", "out", "leave"]) addEventListener(by + how, moved, true);
    addEventListener("submit", sending, true);
  };
  listen();
  visualViewport.addEventListener(bell + "-anew", listen);
  visualViewport.addEventListener(bell + "-renamed", () => { if (again) again(); });
  visualViewport.addEventListener(bell + "-closed", (event) => { closed.set(event.relatedTarget.host, event.relatedTarget); });

  const answers = {
    // \`to\`: where a drag is to end, if the step is one.
    allow: ({ number, facts, to, keys }, on) => {
      if (step === null || step.number !== number) { step = { number, to, keys, allowed: [], ground: null, behind: [], kindred: null, begun: false, done: false, risen: false, dropped: false, finger: false }; stopped = led = last = null; clicks = 0; heard = false; }
      listen();
      if (keys) return {};
      for (let root = on.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) closed.set(root.host, root);
      step.allowed.push({ ...look(on, false), ...(facts ? summed(facts) : {}) });
      return {};
    },
    finger: ({ kind }, on) => {
      const now = look(on, false);
      if (!stopped && !fits(now)) cease({ kind: "touch", on, led: before(fits(now, true)?.leads, now.leads) });
      if (!stopped && step.to && kind === "touchstart") settle();
      const bar = !stopped && step.to && kind === "touchend" ? barred(step.to) : null;
      if (bar) cease({ kind, ...bar });
      if (!stopped) { step.finger = step.begun = true; step.done = kind === "touchend"; }
      return { fits: !stopped };
    },
    // Asked before anything is drawn, only to refuse it: what a place says of itself. It opens nothing, and what is let go of there is judged then, with what lies around it.
    rests: (asked, on) => {
      const now = look(on, false);
      if (step?.to) step.kindred ??= kindred(step.allowed[0].el);
      if (fits(now)) return { rests: true };
      const worded = now.said.own.filter((line) => !now.also.includes(line));
      if (deeds(worded, written(now)).length + now.alarms.form.length > 0 || throws(on)) return { rests: false, by: "words" };
      return deeds(now.said.own, written(now)).length > 0 || pictured(now) ? { rests: false, by: "picture" } : { rests: true };
    },
    over: ({ began }) => {
      const was = stopped && stopped.at >= began ? stopped : null;
      // Nobody hears the end of a finger that was broken off on its way. Nor does the browser always tell of the end of a drag it made itself: that place is judged now.
      if (drawing() && !step.risen) holding ||= step.finger || barred(step.to) !== null;
      const said = { stopped: was && was.kind, clicks, led: was && was.led, elsewhere: was && was.elsewhere, holding, drawing: drawing() };
      forget();
      // Asked once for each thing the step was let through on: the first answer stands.
      if (was) last = was.on;
      step = stopped = null;
      clicks = 0;
      return said;
    },
    which: () => {
      if (last) visualViewport.dispatchEvent(new DragEvent(channel + "-which", { relatedTarget: last }));
      return {};
    },
  };
  visualViewport.addEventListener(channel, (event) => {
    const asked = JSON.parse(event.dataTransfer.getData("text/plain"));
    event.dataTransfer.setData("text/plain", JSON.stringify({ answered: true, ...answers[asked.do](asked, event.relatedTarget) }));
  });
})();`;

/**
 * What only the page's own world can tell the gate, added to it before any script of the page: that a document is being
 * written anew, in the same instant and before what is written runs, for that takes every listener of its window away; what
 * is in a component that shows nothing of itself; and that the page gives itself another address, by which its links may
 * lead elsewhere. It changes nothing of what these functions do. The page can read the text of any function it can reach,
 * and that text names nothing: `bell` is held beside them.
 */
const doorbell = (bell: string): string => `(() => {
  "use strict";
  const [writtenAnew, renamedTo, closedTo] = ["-anew", "-renamed", "-closed"].map((what) => ${JSON.stringify(bell)} + what);
  const apply = Reflect.apply;
  const define = Object.defineProperty;
  const tell = EventTarget.prototype.dispatchEvent;
  const Plain = Event;
  const Naming = MouseEvent;
  const viewOf = Object.getOwnPropertyDescriptor(Document.prototype, "defaultView").get;
  const portOf = Object.getOwnPropertyDescriptor(window, "visualViewport").get;
  const documentOf = Object.getOwnPropertyDescriptor(Node.prototype, "ownerDocument").get;
  const ring = (document, event) => {
    try {
      const view = apply(viewOf, document, []);
      if (view) apply(tell, apply(portOf, view, []), [event]);
    } catch (e) {}
  };
  const put = (on, name, value) => define(on, name, { configurable: true, enumerable: true, writable: true, value });
  const { open, write, writeln } = Document.prototype;
  put(Document.prototype, "open", { open() { const made = apply(open, this, arguments); ring(this, new Plain(writtenAnew)); return made; } }.open);
  // Writing into a document that was closed opens it anew first: nothing is written, then the gate listens again, then what was given is written.
  // A page may take no plain words for markup: then nothing is what the browser itself vouches for.
  const nothing = window.trustedTypes ? trustedTypes.emptyHTML : "";
  const anew = (document) => { apply(write, document, [nothing]); ring(document, new Plain(writtenAnew)); };
  put(Document.prototype, "write", { write() { anew(this); return apply(write, this, arguments); } }.write);
  put(Document.prototype, "writeln", { writeln() { anew(this); return apply(writeln, this, arguments); } }.writeln);
  const { pushState, replaceState } = History.prototype;
  const renamed = () => ring(document, new Plain(renamedTo));
  put(History.prototype, "pushState", { pushState(data, unused) { apply(pushState, this, arguments); renamed(); } }.pushState);
  put(History.prototype, "replaceState", { replaceState(data, unused) { apply(replaceState, this, arguments); renamed(); } }.replaceState);
  const { attachShadow } = Element.prototype;
  put(Element.prototype, "attachShadow", { attachShadow(init) {
    const root = apply(attachShadow, this, arguments);
    if (root.mode === "closed") ring(apply(documentOf, this, []), new Naming(closedTo, { relatedTarget: root }));
    return root;
  } }.attachShadow);
})();`;

type Finger = readonly [kind: "touchstart" | "touchmove" | "touchend", x: number, y: number];
/**
 * Tells an element of a finger at a place in its page, as the browser tells of one, if it still is what was checked
 * (`fits`): asked and told in one go. "taken": the page took it for itself, and the browser then makes no press and no
 * scroll of it. Where it has come to be something else while the finger was on it, it is told that the touch was broken
 * off. Not so of a finger that draws something (`drawn`): on that many a page does what it does as the finger lifts, so it
 * is told nothing more. Runs in the browser library's world (`VOICE`).
 */
const TELL_FINGER = `(one, [kind, x, y], fits, drawn) => {
  if (!fits && (drawn || kind === "touchstart")) return "changed";
  const finger = new Touch({ identifier: 1, target: one, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY, screenX: x, screenY: y, radiusX: 1, radiusY: 1, force: kind === "touchend" ? 0 : 1 });
  const down = kind === "touchend" || !fits ? [] : [finger];
  const taken = !one.dispatchEvent(new TouchEvent(fits ? kind : "touchcancel", { bubbles: true, cancelable: fits, composed: true, touches: down, targetTouches: down, changedTouches: [finger] }));
  return !fits ? "changed" : taken ? "taken" : "told";
}`;

/**
 * How the run speaks to the gate, and has it answer: through a selector engine of the browser library, which runs in a
 * world of script of its own. So nothing of the page hears what is said, nor can say anything itself, and nothing the
 * page has done to its own events is in the way. An event that both of the engine's worlds can hear carries the words, and
 * the element they are of; the answer comes back written on an element that is in no page.
 */
const VOICE = "rpgate";
const VOICE_SOURCE = `({
  query(root, body) { return this.queryAll(root, body)[0]; },
  queryAll(root, body) {
    const { channel, words, finger } = JSON.parse(decodeURIComponent(body));
    const letter = new DragEvent(channel, { relatedTarget: root, dataTransfer: new DataTransfer() });
    letter.dataTransfer.setData("text/plain", JSON.stringify(words));
    const found = [];
    // What a press was stopped on is handed over as the element it is.
    if (words.do === "which") visualViewport.addEventListener(channel + "-which", (event) => { found.push(event.relatedTarget); }, { once: true });
    visualViewport.dispatchEvent(letter);
    if (words.do === "which") return found;
    const answer = document.createElement("i");
    answer.title = letter.dataTransfer.getData("text/plain");
    if (finger) answer.title = (${TELL_FINGER})(root, finger, JSON.parse(answer.title).fits === true, words.drawn === true);
    return [answer];
  }
})`;
let voice: Promise<void> | undefined;
/** Once in a process: the browser library keeps a selector engine for every page it opens afterwards. */
function voiced(): Promise<void> {
  voice ??= selectors.register(VOICE, VOICE_SOURCE, { contentScript: true });
  // One that failed is tried again by the next session, not remembered.
  voice.catch(() => void (voice = undefined));
  return voice;
}

/**
 * What of a press the gate stopped. `kind`: at which event of it ("touch": before a finger was told of, by what it was
 * put on; "touchend": before the end of one was, by the place it was drawn to, as at each event that ends a drag;
 * "leads": it was made, and where it led changed as the page heard of it, so the browser did not go there). `clicks`:
 * how many clicks were made before. `elsewhere`: on another page or in another frame than the one it began in. `on`:
 * what it would have landed on, where that can be told. `led`: nothing has changed but where it leads, or how and where
 * to it sends its form (`submits`): where that was when it was let through.
 */
export type Stopped = { readonly kind: string; readonly clicks: number; readonly elsewhere: boolean; readonly on?: ElementHandle<Element>; readonly led?: Led };
type Led = { readonly submits: boolean; readonly to: string | null };
type Passed = { readonly element: ElementHandle<Element>; readonly facts?: ControlFacts };
type Said = { answered?: boolean; stopped?: string | null; clicks?: number; led?: Led | null; elsewhere?: boolean | null; rests?: boolean; by?: "words" | "picture"; holding?: boolean; drawing?: boolean };

/** The run's side of the gate. */
export class PressGate {
  private readonly channel = `rp-${randomBytes(12).toString("hex")}`;
  private readonly bell = `rp-${randomBytes(12).toString("hex")}`;
  private number = 0;
  private began = 0;
  /** Something of each page the gate was opened in for the step under way, by which it is spoken to. */
  private opened: ElementHandle<Element>[] = [];
  /** Whether the browser made no click of the last press, as far as every page it was opened in could tell. */
  unclicked = false;
  /** Whether a page heard the last step's drag begin and, as far as can be told, not that it was over: it may still be holding what was drawn. */
  holding = false;
  private drawn = false;
  /** Whether the page of the last press is there and did not answer in time after it: what it heard of that cannot be told. */
  silent = false;

  constructor(private readonly page: Page) {}

  /** Puts the gate into every document that opens from now on. Before the first page is asked for. */
  async stand(context: BrowserContext, control: CDPSession): Promise<void> {
    await voiced();
    await context.addInitScript(doorbell(this.bell));
    await this.standIn(control);
  }

  /** The same through one channel of the browser: the window's, or that of a frame that runs apart from it. */
  async standIn(control: CDPSession): Promise<void> {
    await control.send("Page.addScriptToEvaluateOnNewDocument", { source: gate(this.channel, this.bell), worldName: OWN_WORLD, runImmediately: true });
  }

  /**
   * Opens the gate for one press of what the safeguards let through (`SessionGuard.passed`); what is given with no facts
   * is held to how it reads now. `to`: the press begins a drag, which is to end at that place in the page. False where the
   * gate did not answer: then nothing is to be pressed.
   */
  async open(passed: readonly Passed[], { to }: { to?: readonly [number, number] } = {}): Promise<boolean> {
    this.begin();
    this.drawn = to !== undefined;
    for (const { element, facts } of passed) {
      this.opened.push(element);
      if (!(await this.say(element, { do: "allow", number: this.number, ...(to ? { to } : {}), ...(facts ? { facts } : {}) }))) return false;
    }
    return passed.length > 0;
  }

  /** Opens it for a key that presses nothing by itself, in the pages that may hear it: a choice it makes among several is held to the rules on words alone. */
  async openForKeys(frames: readonly Frame[]): Promise<void> {
    this.begin();
    for (const frame of frames) {
      const root = await rootOf(frame);
      if (root && (await this.say(root, { do: "allow", number: this.number, keys: true }))) this.opened.push(root);
    }
  }

  private begin(): void {
    this.number += 1;
    this.began = Date.now();
    this.opened = [];
    this.drawn = false;
  }

  /**
   * Tells of a finger what the step was let through on, and nothing that has come of it meanwhile. `drawn`: it draws
   * something, and its end is told only where a pointer may let go of that. "changed" also where the page it lay on is gone.
   */
  async finger(on: ElementHandle<Element>, kind: Finger[0], [x, y]: readonly [number, number], drawn = false): Promise<"told" | "taken" | "changed"> {
    const told = await this.ask(on, { do: "finger", kind, drawn }, [kind, x, y]);
    return told === "told" || told === "taken" ? told : "changed";
  }

  /**
   * Whether this says nothing of itself against something being drawn to it, or what does: its words, or a picture or a note on it
   * or around it. No answer is a no, and a yes opens nothing: what is let go of there is judged as that is done.
   */
  async rests(on: ElementHandle<Element>): Promise<true | "words" | "picture" | "unread"> {
    const said = await this.say(on, { do: "rests" });
    return said?.rests === true || (said?.by ?? "unread");
  }

  /** Shuts the gate again. What of the press it stopped, if anything: also on a page that has opened meanwhile, or in another frame. */
  async over(): Promise<Stopped | undefined> {
    this.unclicked = true;
    this.holding = this.silent = false;
    let drawing = false;
    const asked = async (by: ElementHandle<Element> | undefined, all = false) => {
      const said = by && (await this.say(by, { do: "over", began: this.began }));
      if (said ? said.clicks : all) this.unclicked = false;
      if (said ? said.holding : all && this.silent && this.drawn) this.holding = true;
      drawing ||= said?.drawing === true;
      return by && said?.stopped ? { said, by } : undefined;
    };
    let found: Awaited<ReturnType<typeof asked>>;
    // Each is asked, for that shuts it; the first that was stopped is what is told of.
    for (const by of this.opened.splice(0)) {
      const one = await asked(by, true);
      found ??= one;
    }
    const late = this.silent;
    // What the page it began in heard of it says nothing of the rest: another frame may lie under the pointer by then.
    const elsewhere = found === undefined;
    if (elsewhere) found = (await Promise.all(this.page.frames().map(async (frame) => asked(await rootOf(frame))))).find((one) => one !== undefined);
    // Another page that is slow to answer says nothing of this one.
    this.silent = late;
    if (!found) return undefined;
    // What the page it began in was to hear of the end came to another.
    this.holding ||= drawing;
    const on = await found.by.$(this.voice({ do: "which" })).catch(() => null);
    return { kind: found.said.stopped!, clicks: found.said.clicks ?? 0, elsewhere: elsewhere || found.said.elsewhere === true, ...(on ? { on } : {}), ...(found.said.led ? { led: found.said.led } : {}) };
  }

  /** Undefined where no gate answered: the page is gone, or is no page that has one. */
  private async say(on: ElementHandle<Element>, words: Record<string, unknown>): Promise<Said | undefined> {
    const said = JSON.parse((await this.ask(on, words)) ?? "{}") as Said;
    return said.answered ? said : undefined;
  }

  /** What was answered, as it was written. Undefined where nothing was, or not soon: a page that is only being opened may not. */
  private async ask(on: ElementHandle<Element>, words: Record<string, unknown>, finger?: Finger): Promise<string | undefined> {
    const answer = async (): Promise<string | undefined> => {
      const written = await on.$(this.voice(words, finger));
      const said = await written?.getAttribute("title");
      void written?.dispose().catch(() => undefined);
      return said ?? undefined;
    };
    return soon(answer(), 4_000, () => (this.silent = true));
  }

  private voice(words: Record<string, unknown>, finger?: Finger): string {
    return `${VOICE}=${encodeURIComponent(JSON.stringify({ channel: this.channel, words, ...(finger ? { finger } : {}) })).replaceAll("'", "%27")}`;
  }
}

/** The root element of a frame's page, if it answers soon: one that is only being opened may not. Found by the browser library, whatever the page's own script says it is. */
const rootOf = (frame: Frame): Promise<ElementHandle<Element> | undefined> => soon(frame.$(":root").then((root) => root ?? undefined), 1_000);

/** What comes of it, or undefined where that is not there in time (`late` is told), or is an error. */
function soon<Of>(coming: Promise<Of | undefined>, ms: number, late?: () => void): Promise<Of | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([coming.catch(() => undefined), new Promise<undefined>((resolve) => (timer = setTimeout(() => (late?.(), resolve(undefined)), ms)))]).finally(() => clearTimeout(timer));
}
