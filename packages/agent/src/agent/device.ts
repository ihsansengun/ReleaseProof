// What a test looks at the website on: the window its instructions name, of a desktop browser or of a phone, and the one
// it always was where they name none. A test may have several; each browser session is on one of them, from its opening to
// its end.
//
// A phone here is the same browser in a window of a phone's size, with touch, that names a phone to the website, as
// Playwright's own description of the phone has it. Two things of that description are left out on purpose:
//
// - Its two or three picture dots to each pixel of the page. Every picture of a test has one dot to a pixel, so that a
//   place in the picture is that place in the window: for a click, for the frame around what was found, and for the
//   cover over a field that holds a secret.
// - Its zooming of a page out until it fits (`isMobile`). A page that does not say how wide a phone should draw it, or
//   that is wider than the window, is then drawn smaller than its own measures say, or moves in the window without
//   its own measures moving. A cover would lie beside the secret it is to cover. Here such a page is drawn at the
//   phone's width, and `inspect` says of it what a real phone would do.
import { devices } from "playwright";
import { z } from "zod";

export const DEVICE_KINDS = ["desktop", "phone"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export type Size = { readonly width: number; readonly height: number };

/** A device the instructions name, as they were read. A side they give no number for is null. */
export const DeviceDraft = z.object({ kind: z.enum(DEVICE_KINDS), width: z.number().nullable(), height: z.number().nullable() });
export type DeviceDraft = z.infer<typeof DeviceDraft>;

/**
 * One window a test looks at the website in. Every picture taken in it is `width` by `height`, so a place in one is a
 * place in the window. `asked`: the sides the instructions name that this test does not open a window of, as they
 * name them; the window's own are then the nearest it opens. Absent where it is what they name.
 */
export type Device = Size & { readonly id: string; readonly kind: DeviceKind; readonly asked?: { readonly width?: number; readonly height?: number } };

/** The window where the instructions name none, and its height where they name a width alone. */
export const DESKTOP: Size = { width: 1280, height: 800 };

/** The phone: Playwright's description of a common one, for the browser this engine drives. */
const DESCRIBED = devices["Pixel 7"]!;
/** Its window, below the browser's own bars. */
export const PHONE: Size = { width: DESCRIBED.viewport.width, height: DESCRIBED.viewport.height };

/**
 * The smallest and the largest window a test opens. A larger one would come near what the model takes as a picture of
 * a browser: it refuses one past 2,576 pixels a side or 4,784 squares of 28 pixels.
 */
export const WINDOW_BOUNDS: Record<DeviceKind, { width: readonly [number, number]; height: readonly [number, number] }> = {
  desktop: { width: [320, 1920], height: [480, 1080] },
  phone: { width: [320, 500], height: [480, 1000] },
};

/** The most devices one test looks at the website on. */
export const MOST_DEVICES = 4;

/**
 * The devices a test looks at the website on, from what its instructions were read to name, in their order, the same one
 * once: the first is the one the test begins on. `leftOut`: how many more they name than a test takes.
 */
export function devicesOf(drafts: readonly DeviceDraft[]): { devices: Device[]; leftOut: number } {
  const found: Omit<Device, "id">[] = [];
  for (const draft of drafts.length > 0 ? drafts : [{ kind: "desktop" as const, width: null, height: null }]) {
    const own = draft.kind === "phone" ? PHONE : DESKTOP;
    const asked: { width?: number; height?: number } = {};
    const side = (name: "width" | "height"): number => {
      const named = draft[name];
      if (named === null || !Number.isFinite(named)) return own[name];
      const [least, most] = WINDOW_BOUNDS[draft.kind][name];
      const given = Math.min(most, Math.max(least, Math.round(named)));
      if (given !== named) asked[name] = named;
      return given;
    };
    const one = { kind: draft.kind, width: side("width"), height: side("height") };
    if (found.some((other) => other.kind === one.kind && other.width === one.width && other.height === one.height)) continue;
    found.push({ ...one, ...(Object.keys(asked).length > 0 ? { asked } : {}) });
  }
  return { devices: found.slice(0, MOST_DEVICES).map((device, index) => ({ id: `d${index + 1}`, ...device })), leftOut: Math.max(0, found.length - MOST_DEVICES) };
}

/** A device in words: "desktop, 1280×800". */
export const deviceWords = (device: Pick<Device, "kind" | "width" | "height">): string => `${device.kind}, ${device.width}×${device.height}`;

/** The sides of a window the instructions name and this test does not open, in words: "3840 wide and 2160 high". Undefined where it opens what they name. */
export function askedWords({ asked }: Pick<Device, "asked">): string | undefined {
  if (!asked) return undefined;
  return [asked.width === undefined ? "" : `${asked.width} wide`, asked.height === undefined ? "" : `${asked.height} high`].filter(Boolean).join(" and ");
}

/** What a report says of such a window. */
export function notAsAskedWords(device: Device): string | undefined {
  const named = askedWords(device);
  if (named === undefined) return undefined;
  const { width, height } = WINDOW_BOUNDS[device.kind];
  return `The instructions name a ${device.kind === "phone" ? "phone" : "window"} ${named}. This test opens ${device.kind === "phone" ? "phones" : "windows"} from ${width[0]}×${height[0]} to ${width[1]}×${height[1]}, so the website was looked at in one of ${device.width}×${device.height}.`;
}

/** Said where the instructions name more devices than a test takes: those were not looked at. */
export const devicesLeftOutWords = (count: number): string =>
  `The instructions name ${count} more ${count === 1 ? "device or window size" : "devices or window sizes"} than one test takes (${MOST_DEVICES}); ${count === 1 ? "it was" : "they were"} not looked at.`;

/** About how many tokens the model counts a picture of a window at: one for each square of 28 pixels, and never less than the usual window's, with room. */
export const pictureTokens = (size: Size): number => Math.max(1_600, Math.ceil(size.width / 28) * Math.ceil(size.height / 28));

/** What a phone's browser session is opened with (`SessionOptions.phone`). */
export const PHONE_SESSION = { screen: { ...(DESCRIBED as { screen?: Size }).screen ?? PHONE }, userAgent: DESCRIBED.userAgent };
