import { createWriteStream, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";

/**
 * The look of the text on screen (fact cards and thumbnail title), chosen by the script writer
 * per video so it matches the topic: e.g. a festival gets warm gold and a decorative font,
 * a court story a calm dark box and a plain bold font, a kids story bright colours and a round font.
 * Fonts are free Google Fonts (OFL/Apache), downloaded at render time.
 */

type Script = "latin" | "telugu";
interface FontInfo {
  path: string; // path in github.com/google/fonts
  mood: string;
  scripts: Script[];
}

const FONTS: Record<string, FontInfo> = {
  "Anton": { path: "ofl/anton/Anton-Regular.ttf", mood: "tall, bold, urgent news", scripts: ["latin"] },
  "Bebas Neue": { path: "ofl/bebasneue/BebasNeue-Regular.ttf", mood: "clean headline capitals, sport, tech", scripts: ["latin"] },
  "Poppins": { path: "ofl/poppins/Poppins-Bold.ttf", mood: "modern and friendly, explainers, health", scripts: ["latin"] },
  "Archivo Black": { path: "ofl/archivoblack/ArchivoBlack-Regular.ttf", mood: "heavy and serious, politics, law, business", scripts: ["latin"] },
  "Playfair Display": { path: "ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf", mood: "elegant serif, culture, history, obituaries", scripts: ["latin"] },
  "Lobster": { path: "ofl/lobster/Lobster-Regular.ttf", mood: "festive script, festivals, celebrations, food", scripts: ["latin"] },
  "Bangers": { path: "ofl/bangers/Bangers-Regular.ttf", mood: "comic, fun, entertainment, kids", scripts: ["latin"] },
  "Chewy": { path: "apache/chewy/Chewy-Regular.ttf", mood: "soft and playful, kids, rhymes", scripts: ["latin"] },
  "Ramabhadra": { path: "ofl/ramabhadra/Ramabhadra-Regular.ttf", mood: "bold Telugu headline, news", scripts: ["telugu", "latin"] },
  "Mandali": { path: "ofl/mandali/Mandali-Regular.ttf", mood: "clean modern Telugu, explainers", scripts: ["telugu", "latin"] },
  "Suranna": { path: "ofl/suranna/Suranna-Regular.ttf", mood: "traditional Telugu, culture, devotion, festivals", scripts: ["telugu", "latin"] },
  "Tenali Ramakrishna": { path: "ofl/tenaliramakrishna/TenaliRamakrishna-Regular.ttf", mood: "decorative Telugu, stories, celebrations", scripts: ["telugu", "latin"] },
  "Timmana": { path: "ofl/timmana/Timmana-Regular.ttf", mood: "playful Telugu, fun, kids", scripts: ["telugu", "latin"] },
  "Baloo Tammudu 2": { path: "ofl/balootammudu2/BalooTammudu2%5Bwght%5D.ttf", mood: "round friendly Telugu, kids, health", scripts: ["telugu", "latin"] },
};

const scriptOf = (language: string): Script => (/telugu/i.test(language) ? "telugu" : "latin");

/** Fonts that can write `language`, for the prompt. */
export const fontChoices = (language: string) =>
  Object.entries(FONTS)
    .filter(([, f]) => f.scripts[0] === scriptOf(language))
    .map(([name, f]) => `"${name}" (${f.mood})`)
    .join(", ");

/** What the model returns; everything optional so a bad answer never breaks the script. */
export const ThemeSchema = z
  .object({
    font: z.string().optional(),
    text_color: z.string().optional(),
    box_color: z.string().optional(),
    size: z.string().optional(),
  })
  .partial()
  .optional()
  .catch(undefined);
export type RawTheme = z.infer<typeof ThemeSchema>;

export interface Theme {
  font: string;
  textColor: string; // #RRGGBB
  boxColor: string;
  scale: number; // card text size multiplier
}

const HEX = /^#?[0-9a-f]{6}$/i;
const hex = (v: string | undefined, dflt: string) => (v && HEX.test(v.trim()) ? `#${v.trim().replace("#", "").toUpperCase()}` : dflt);

const luminance = (h: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** Turns the model's choice into a safe, readable theme for `language`. */
export function resolveTheme(raw: RawTheme, language: string, fallbackFont: string): Theme {
  const font = raw?.font && FONTS[raw.font]?.scripts[0] === scriptOf(language) ? raw.font : fallbackFont;
  const boxColor = hex(raw?.box_color, "#1D6AC0");
  let textColor = hex(raw?.text_color, "#FFFFFF");
  // Text must be easy to read on the box (WCAG 4.5:1); otherwise use white or black, whichever reads better.
  if (contrast(textColor, boxColor) < 4.5) textColor = contrast("#FFFFFF", boxColor) >= contrast("#000000", boxColor) ? "#FFFFFF" : "#000000";
  const scale = raw?.size === "large" ? 1.2 : raw?.size === "small" ? 0.85 : 1;
  return { font, textColor, boxColor, scale };
}

/** #RRGGBB -> ASS colour &H00BBGGRR. */
export const assColour = (h: string) => `&H00${h.slice(5, 7)}${h.slice(3, 5)}${h.slice(1, 3)}`;

/** Downloads the theme's font into `dir` (used as ffmpeg's fontsdir). Falls back to the default font if offline. */
export async function ensureFont(theme: Theme, dir: string, fallbackFont: string): Promise<Theme> {
  const info = FONTS[theme.font];
  if (!info) return theme;
  mkdirSync(dir, { recursive: true });
  const file = join(dir, decodeURIComponent(info.path.split("/").pop()!));
  if (existsSync(file) && statSync(file).size > 1000) return theme;
  const res = await fetch(`https://raw.githubusercontent.com/google/fonts/main/${info.path}`, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (!res?.ok || !res.body) {
    console.warn(`    note: could not download font "${theme.font}", using ${fallbackFont}`);
    return { ...theme, font: fallbackFont };
  }
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(file));
  return theme;
}
