/**
 * Whether a text of a page holds a value an approved check's journey used (a value of its fixture's answer, or a
 * text it typed), for the page inventory taken after that journey; and what this engine takes for a number in a
 * page's text, which that inventory writes as `#` (here, so that the inventory and this comparison hold to one rule).
 *
 * The values are held by the check that used them. What is made of them here is a test, yes or no, handed to the
 * pages looked at after the journey, and never the values: nothing here writes, keeps or hands anything back.
 *
 * HOW A VALUE IS LOOKED FOR. Both the value and the text are brought to one form (NFKC), case-folded (by way of
 * upper case, so that "Straße" and "STRASSE" are one value), brought to one form again, and stripped of every
 * character that is not a letter or a digit: spaces, marks, punctuation, line breaks and characters that are not
 * seen are all taken out. So "Jane Fixture", "JANE<br>fixture", "Jane | Fixture" and "janefixture" are one text.
 * Each value is looked for in two forms: as it was typed or answered, and with every number in it written as `#`,
 * as the inventory writes a page's text (the `#` then goes with the rest that is not a letter or a digit).
 *   - A value of four characters or more in that form is looked for anywhere in the text in that form.
 *   - A shorter one is looked for as whole words only: a word of the text, or words that stand next to each
 *     other and together are the value ("Amy" in "Hi, AMY!" and in "A my", not in "Amyloid"). Inside a word it
 *     would be found in almost any text.
 *   - Each part of a value between characters that are not letters or digits ("zebracorn", "example" and "test"
 *     of "zebracorn@example.test") is looked for too: as a whole word if it is three characters or more, and
 *     anywhere in the text as well if it is six or more. So a value a page shows in pieces, one in each of the
 *     elements that stand next to each other, is found in each piece that is a whole part of it.
 *   - A form, or a part, with nothing in it but numbers is not looked for: the inventory writes no number, so no
 *     text it writes holds one. Nor is one with no letter and no digit in it, which has nothing to be found by.
 * It finds more than the value: a text that holds the same letters and digits in a row, whatever stands between
 * them, holds it here, and so does one with a word that is a part of it. That is meant. Leaving out too much is the
 * price; a value written out is not.
 *
 * IT IS A FILTER OF THE VALUES THE JOURNEY IS KNOWN TO HAVE USED, AS FAR AS IT GOES, and no more: it does not find a
 * value split inside a word between two elements in either piece alone; one glued to other letters inside one text
 * where it is shorter than four characters, or the part of it glued is shorter than six; one spread over more than
 * `JOURNEY_TEXT_MARGIN` characters where a text is cut; or one shown in another encoding or spelling. And it knows
 * nothing of what the application shows that the journey did not type and its fixture did not answer.
 *
 * WHAT IT DOES NOT SEE. Only a text it is handed: a test of the parts of a text that was cut short is a test of
 * those parts. So a page's reader hands back every text it cuts `JOURNEY_TEXT_MARGIN` characters longer than it
 * keeps, on the side it cuts it on, and the text is tested before it is cut to what is kept: a value no longer
 * than that margin which reaches into what is kept is then wholly in what was tested. A value longer than
 * `JOURNEY_VALUE_LONGEST` characters is no value a page could be held against so: a journey that used one has no
 * inventory after it.
 */

/**
 * What this engine takes for a number in a page's text, and the inventory writes as `#`:
 *   - every character Unicode calls a number: decimal digits of any script, letter numerals (the Roman numeral
 *     characters, Hangzhou numerals) and other numerals (superscripts, fractions, circled numbers);
 *   - the Han numerals, plain and financial, and the two pictures of a number that are not numbers to Unicode;
 *   - a run of those with the marks that group them or part them, and a sign standing before it, as one number.
 * It does NOT take a number written in words ("twelve", "douze") or in Latin letters ("VIII") for one: those
 * stay as they are. docs/check-runner.md says so.
 */
export const NUMERAL = String.raw`[\p{N}〇一二三四五六七八九十百千万萬億亿兆零壹貳贰參叁肆伍陸陆柒捌玖拾佰仟两兩廿卅卌皕壱弐参\u{1f51f}\u{1f4af}]`;
export const NUMBERS = new RegExp(String.raw`(?:(?<![\p{L}\p{N}])[-+−])?${NUMERAL}+(?:[.,'   ]${NUMERAL}+)*`, "gu");

/** A text with every number in it written as `#`, as the inventory writes a page's text: before the text is brought to one form, and again after. */
export function numbersWritten(text: string): string {
  return text.replace(NUMBERS, "#").normalize("NFKC").replace(NUMBERS, "#");
}

/** The longest a value of a journey's may be, in UTF-16 code units as it was typed or answered, for an inventory to be taken after that journey. */
export const JOURNEY_VALUE_LONGEST = 256;
/**
 * How many characters more than it keeps a page's reader hands back of a text it cuts, on each side it cuts it on,
 * when a page is looked at after a journey: twice the longest value, so that a value shown with more between its
 * letters than it was typed with (a space, a line, a mark) still fits.
 */
export const JOURNEY_TEXT_MARGIN = 512;
/** A value shorter than this, in the form it is compared in, is looked for as whole words only. */
export const JOURNEY_VALUE_WITHIN_WORDS = 4;
/** A part of a value at least this long, in the form it is compared in, is looked for as a whole word. */
export const JOURNEY_VALUE_PART_SHORTEST = 3;
/** A part of a value at least this long is also looked for anywhere in a text. */
export const JOURNEY_VALUE_PART_WITHIN = 6;

const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/gu;
const folded = (text: string): string => text.normalize("NFKC").toUpperCase().toLowerCase().normalize("NFKC");
/** A form with nothing in it but what the inventory writes as `#`: no text the inventory writes can hold it. */
const ONLY_NUMBERS = new RegExp(String.raw`^${NUMERAL}+$`, "u");

/** A text in the form values are compared in: one form, case-folded, with nothing in it but letters and digits. */
export function comparedForm(text: string): string {
  return folded(text).replace(NOT_LETTER_OR_DIGIT, "");
}

/** The words of a text, each in the form values are compared in: its runs of letters and digits. */
function wordsOf(text: string): string[] {
  return folded(text).split(NOT_LETTER_OR_DIGIT).filter((word) => word !== "");
}

/**
 * The test of whether a text holds one of `values`, as above; undefined if any of them is longer than
 * `JOURNEY_VALUE_LONGEST`, since no page's text could then be held against it.
 */
export function journeyValueTest(values: readonly string[]): ((text: string) => boolean) | undefined {
  if (values.some((value) => value.length > JOURNEY_VALUE_LONGEST)) return undefined;
  const anywhere = new Set<string>();
  const whole = new Set<string>();
  const sought = (form: string) => form !== "" && !ONLY_NUMBERS.test(form);
  for (const value of values) {
    for (const written of [value, numbersWritten(value)]) {
      const form = comparedForm(written);
      if (sought(form)) (form.length >= JOURNEY_VALUE_WITHIN_WORDS ? anywhere : whole).add(form);
      for (const part of wordsOf(written)) {
        if (!sought(part) || part.length < JOURNEY_VALUE_PART_SHORTEST) continue;
        whole.add(part);
        if (part.length >= JOURNEY_VALUE_PART_WITHIN) anywhere.add(part);
      }
    }
  }
  const within = [...anywhere];
  return (text: string): boolean => {
    if (typeof text !== "string" || text === "") return false;
    const compared = comparedForm(text);
    if (within.some((form) => compared.includes(form))) return true;
    if (whole.size === 0) return false;
    // A word that is a short value or a part of one, or words next to each other that together are a short value.
    // (Words are joined only while they are shorter together than a value looked for inside words: no short value
    // is longer.)
    const words = wordsOf(text);
    for (let at = 0; at < words.length; at++) {
      let joined = "";
      for (let next = at; next < words.length && joined.length < JOURNEY_VALUE_WITHIN_WORDS; next++) {
        joined += words[next];
        if (whole.has(joined)) return true;
      }
    }
    return false;
  };
}
