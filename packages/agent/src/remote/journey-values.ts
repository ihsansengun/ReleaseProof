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
 *   - A value with no letter and no digit in it has nothing to be looked for by, and is not.
 * It finds more than the value: a text that holds the same letters and digits in a row, whatever stands between
 * them, holds it here. That is meant. Leaving out too much is the price; a value written out is not.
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

const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/gu;
const folded = (text: string): string => text.normalize("NFKC").toUpperCase().toLowerCase().normalize("NFKC");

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
  const forms = new Set<string>();
  for (const value of values) for (const form of [comparedForm(value), comparedForm(numbersWritten(value))]) if (form !== "") forms.add(form);
  const within = [...forms].filter((form) => form.length >= JOURNEY_VALUE_WITHIN_WORDS);
  const whole = new Set([...forms].filter((form) => form.length < JOURNEY_VALUE_WITHIN_WORDS));
  return (text: string): boolean => {
    if (typeof text !== "string" || text === "") return false;
    const compared = comparedForm(text);
    if (within.some((form) => compared.includes(form))) return true;
    if (whole.size === 0) return false;
    // A word, or words next to each other, that together are a short value. (Words are joined only while they
    // are shorter together than a value looked for inside words: no short value is longer.)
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
