// The files an agent's test may put into a file field. They are made here, by code, and are the same in every test:
// nothing is read from the machine the test runs on, and neither the model nor a page says what is in one or what it is
// called. The model chooses a kind, and that is all.
import { crc32, deflateSync } from "node:zlib";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

/** The name of the tool, and of its step in a record. */
export const ATTACH = "attach_file";

const KINDS = ["picture", "text", "pdf"] as const;
export type FileKind = (typeof KINDS)[number];

/** Nothing but what is pressed and a kind: a call that also gives a name, a path or contents is not carried out. */
export const AttachInput = z.strictObject({ ref: z.string().min(1).max(40), kind: z.enum(KINDS) });
export type AttachInput = z.infer<typeof AttachInput>;

/** Offered only in a test that may send forms. */
export const ATTACH_TOOL: Anthropic.Beta.BetaTool = {
  name: ATTACH,
  description: "Presses a control of the page that opens a file field, and puts one small made-up file into that field, as a visitor would who chooses a file there. left_click opens nothing in this browser, so use this in its place. Name what a visitor presses for it, by its reference: the field itself, or the button or the label that is shown for it. It is a click like any other, and what a click may not press this may not either. Where the press opens no file field, no file is put anywhere. You choose the kind of file and nothing else: what is in it is fixed. Send a file of another kind than the field asks for only to see that it is turned down. The page may send the file at once, or with its form.",
  input_schema: {
    type: "object",
    properties: {
      ref: { type: "string", description: "The reference of what opens the file field: the field itself, its button or its label, as read_page or find gave it." },
      kind: { type: "string", enum: [...KINDS], description: "picture: a PNG of plain shapes, 1200 by 900 pixels. text: a plain text file of one line. pdf: a document of one page with one line on it." },
    },
    required: ["ref", "kind"],
    additionalProperties: false,
  },
};

const LINE = "A made-up file for a test of this website. It is about nobody.";

/** A picture of plain shapes: a sky, a sun, a hill and the ground. It holds its size and its dots, and no word on who made it, when or with what. */
function picture(): Buffer {
  const [width, height] = [1_200, 900];
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const colour = (x - 930) ** 2 + (y - 210) ** 2 < 95 ** 2 ? [250, 205, 80] : y > 690 ? [95, 145, 85] : y > 330 + Math.abs(x - 420) * 0.8 ? [120, 130, 150] : [170, 205, 235];
      rows.set(colour, y * (1 + width * 3) + 1 + x * 3);
    }
  }
  const part = (name: string, data: Buffer): Buffer => {
    const named = Buffer.concat([Buffer.from(name, "latin1"), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([length, named, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  // Eight bits for each of red, green and blue.
  head.set([8, 2], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), part("IHDR", head), part("IDAT", deflateSync(rows, { level: 9 })), part("IEND", Buffer.alloc(0))]);
}

/** A document of one page with one line on it, and nothing said of who made it or when. */
function pdf(): Buffer {
  const shown = `BT /F1 14 Tf 72 760 Td (${LINE}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${shown.length} >>\nstream\n${shown}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let words = "%PDF-1.4\n";
  const starts = objects.map((object, index) => {
    const at = words.length;
    words += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const table = words.length;
  words += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(words, "latin1");
}

const MADE: Record<FileKind, { name: string; mimeType: string; what: string; make: () => Buffer }> = {
  picture: { name: "test-picture.png", mimeType: "image/png", what: "a picture of plain shapes", make: picture },
  text: { name: "test-note.txt", mimeType: "text/plain", what: "a text of one line", make: () => Buffer.from(`${LINE}\n`, "utf8") },
  pdf: { name: "test-document.pdf", mimeType: "application/pdf", what: "a document of one page", make: pdf },
};
const made = new Map<FileKind, Buffer>();

/** A file as it goes into a field. Made the first time it is asked for. */
export function madeFile(kind: FileKind): { name: string; mimeType: string; buffer: Buffer } {
  const buffer = made.get(kind) ?? MADE[kind].make();
  made.set(kind, buffer);
  return { name: MADE[kind].name, mimeType: MADE[kind].mimeType, buffer };
}

/** A file in the run's own words: what it is called, and what it is. */
export const fileWords = (kind: FileKind): string => `${MADE[kind].name}, ${MADE[kind].what}`;

/** Whether nothing comes of pressing it, for the page has switched it off. Run in the page. */
export const SWITCHED_OFF = (element: Element): boolean => element.matches(":disabled");

/** Whether an element is a file field itself, and not what opens one. Run in the page. */
export const FILE_FIELD = (element: Element): boolean => element instanceof HTMLInputElement && element.type === "file";

/** Whether two are one and the same element. Run in the page. */
export const SAME = (element: Element, _given: undefined, beside?: Element): boolean => element === beside;

/** One of the labels of a file field: a press on it opens the field. Null past the last. Run in the page. */
export const LABEL_OF = (field: Element, at: number): Element | null => (field as HTMLInputElement).labels?.[at] ?? null;

/** How many names of one field are looked at. */
export const MOST_NAMES = 20;
/** One of what names a file field on the page, wherever it stands: its labels, and what the field says it is labelled by. Null past the last. Run in the page. */
export const NAMES_FIELD = (field: Element, at: number): Element | null => {
  const by = (field.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
  const root = field.getRootNode() as Document | ShadowRoot;
  return [...((field as HTMLInputElement).labels ?? []), ...by.flatMap((id) => root.getElementById(id) ?? [])][at] ?? null;
};

/** What a file field says of itself, and whether the page it is in is of the website under test. Run in the page. */
export const FIELD_SAYS = (field: Element, origin: string): { ours: boolean; folder: boolean; takes: string } => {
  const one = field as HTMLInputElement;
  return { ours: window.origin === origin, folder: one.webkitdirectory, takes: one.accept.trim() };
};
