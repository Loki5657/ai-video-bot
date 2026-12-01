import { geminiJson } from "../gemini";
import type { Settings } from "../config";
import { fontChoices } from "../video/themes";
import {
  OutlineSchema,
  ScenesSchema,
  ShortSchema,
  type Facts,
  type Outline,
  type Scene,
  type ShortScript,
} from "../types";

export const countWords = (scenes: Scene[]): number =>
  scenes.reduce((n, s) => n + s.text.trim().split(/\s+/).filter(Boolean).length, 0);

const factsBlock = (f: Facts) => f.facts.map((x, i) => `${i + 1}. ${x.claim}`).join("\n");

export async function writeOutline(angle: string, facts: Facts, system: string, language: string, shopping = false): Promise<Outline> {
  const products = shopping
    ? `\nproducts = 0-3 short ENGLISH Amazon India search terms for things a viewer could buy to do what this video explains (e.g. "egg incubator 48 eggs", "drip irrigation kit 1 acre", "neem oil spray"). Only real, directly useful products; [] if none fit (e.g. a news story or a government scheme).`
    : "";
  const prompt = `Facts you may use:\n${factsBlock(facts)}\n
Video angle: ${angle}
Plan a YouTube explainer of 8-10 minutes. Return JSON:
{"title":"clear, honest, under 90 characters, no clickbait lies; START with the main search words exactly as viewers type or say them (often English words in English letters, e.g. \"Soil Health Card\", \"Drip Irrigation\", \"PM Kisan\"), then the hook in the video's language, parts separated by \" | \" (e.g. \"Soil Health Card | మీ నేలకు ఉచిత పరీక్ష | పూర్తి వివరాలు\")","description":"2-3 sentence summary","tags":["up to 12 tags"],"thumbnail_text":"2-3 BIG words for the thumbnail that make people click, true to the facts (a number, price or key word works best, e.g. \"₹5,000 Incubator!\" or \"21 రోజుల్లో పిల్లలు!\"), in the video's language, never the full title","thumbnail_picture":"in ENGLISH, one bright eye-catching real-looking photo for the thumbnail that shows the topic at a glance: who is in it (an Indian farmer, man or woman, with a clear happy, surprised or proud face) and the key physical thing shown big and close (e.g. \"a smiling Indian farmer in a lush green paddy field holding a handful of rich dark soil, close-up\"); real objects only (soil, crops, animals, tools, machines), never papers, cards, phones, screens, signs or anything with writing",${shopping ? '"products":["..."],' : ""}"theme":{"font":"...","text_color":"#RRGGBB","box_color":"#RRGGBB","size":"small|medium|large"},"sections":[{"heading":"...","points":["what this section covers, using only the facts"]}]}
Use 6 to 8 sections: a hook/intro, the main story in logical order, why it matters, what happens next, and a short wrap-up.
theme = the look of the on-screen fact cards and thumbnail title, chosen to match THIS story's mood and subject
(e.g. a lamp festival: warm saffron or deep maroon box with gold or cream text and a festive font; a court case: navy or charcoal box,
white text, a heavy plain font; a disaster: dark red or black box; health: teal or green; tech: purple or electric blue).
Pick the font from: ${fontChoices(language)}. Text and box colours must contrast strongly so the text is easy to read.${products}`;
  return geminiJson(prompt, OutlineSchema, { system, temperature: 0.5 });
}

export async function writeLong(
  outline: Outline,
  facts: Facts,
  settings: Settings,
  system: string,
): Promise<Scene[]> {
  const total = Math.round((settings.longWords.min + settings.longWords.max) / 2);
  const perSection = Math.round(total / outline.sections.length);
  const half = Math.ceil(outline.sections.length / 2);
  const chunks = [outline.sections.slice(0, half), outline.sections.slice(half)];

  const scenes: Scene[] = [];
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    const target = perSection * chunk.length;
    const sceneCount = Math.round(target / 35);
    const prev = scenes.slice(-2).map((s) => s.text).join(" ");
    const prompt = `Facts you may use:\n${factsBlock(facts)}\n
Full outline (for context): ${JSON.stringify(outline.sections)}
Write the narration ONLY for these sections: ${JSON.stringify(chunk)}
LENGTH IS REQUIRED: write ${Math.round(target * 0.95)}-${Math.round(target * 1.1)} words in total (about ${perSection} per section), as about ${sceneCount} scenes of 30-40 words each.
Reach the length by explaining each fact more deeply: background and context, why it matters to ordinary viewers, what the steps or terms mean, and smooth transitions. Do NOT add facts, names, numbers or quotes that are not in the list.
${c === 0 ? "Start with a strong hook in the first sentence." : `Continue smoothly from: "${prev}"`}
${c === chunks.length - 1 ? "End with a short wrap-up that asks viewers to like, share and subscribe to ${settings.channelName}. Mention that sources are in the description." : "Do not wrap up yet."}
Return JSON: {"scenes":[{"text":"...","visual_keywords":["..."],"photo":"... or null","card":"... or null"}]}`;
    let part = (await geminiJson(prompt, ScenesSchema, { system, temperature: 0.6 })).scenes;

    // One expansion pass if the chunk came out clearly short.
    const got = countWords(part);
    if (got < target * 0.85) {
      console.log(`    Chunk ${c + 1} is short (${got}/${target} words), expanding...`);
      const expand = `Facts you may use:\n${factsBlock(facts)}\n
Here is narration for part of a video, split into scenes:\n${JSON.stringify(part)}\n
It is ${got} words but must be at least ${target} words. Rewrite it to about ${sceneCount} scenes of 30-40 words each, keeping the same order, opening and ending.
Add length ONLY by explaining the existing facts more deeply (context, why it matters, what terms mean, transitions). Do NOT add any new facts, names, numbers or quotes.
Return JSON: {"scenes":[{"text":"...","visual_keywords":["..."],"photo":"... or null","card":"... or null"}]}`;
      const longer = (await geminiJson(expand, ScenesSchema, { system, temperature: 0.5 })).scenes;
      if (countWords(longer) > got) part = longer;
    }
    // One shortening pass if the chunk came out clearly long (the video must fit the length asked for).
    const now = countWords(part);
    if (now > target * 1.25) {
      console.log(`    Chunk ${c + 1} is long (${now}/${target} words), shortening...`);
      const shorten = `Here is narration for part of a video, split into scenes:\n${JSON.stringify(part)}\n
It is ${now} words but must be about ${target} words (at most ${Math.round(target * 1.1)}). Rewrite it to about ${sceneCount} scenes of 30-40 words each,
keeping the same order, opening and ending and the most important facts. Do not add anything new. Keep each scene's photo/card if the scene stays.
Return JSON: {"scenes":[{"text":"...","visual_keywords":["..."],"photo":"... or null","card":"... or null"}]}`;
      const shorter = (await geminiJson(shorten, ScenesSchema, { system, temperature: 0.4 })).scenes;
      const got2 = countWords(shorter);
      if (got2 < now && got2 >= target * 0.8) part = shorter;
    }
    scenes.push(...part);
  }
  return scenes;
}

export async function writeShort(
  outline: Outline,
  facts: Facts,
  settings: Settings,
  system: string,
): Promise<ShortScript> {
  const prompt = `Facts you may use:\n${factsBlock(facts)}\n
Long video title: ${outline.title}
Write a vertical short video of ${settings.shortWords.min}-${settings.shortWords.max} words of narration in total (${settings.shortWords.max <= 80 ? "about 35-50 seconds: tight, every sentence earns its place, so people watch to the end" : "about 45-55 seconds"}). It must be at least ${settings.shortWords.min} words.
Structure: a hook of at most 12 words that makes people keep watching, then the key facts, then a one-line ending${settings.kind === "kids" ? "" : `
that tells viewers, in one short friendly sentence, to watch the full video on the ${settings.channelName} YouTube channel and subscribe`}.
The first scene's text must be exactly the hook. Scenes are 1-2 sentences each.
Also write, for the best reach:
- title: the YouTube title, at most 70 characters, starting with the words people actually search for (an English search word like
  "Egg Incubator" may be mixed into a ${settings.language} title), curious but honest, no clickbait lies, no hashtags.
- caption: 2-3 sentences that make people want to watch, ending with a simple question that invites comments.
- hashtags: 8-12, without the # sign: a mix of broad ones, specific ones for this subject, and ones for the audience's language and region
  (e.g. Telugu). No #Shorts (added automatically), no misleading or unrelated tags.
Return JSON: {"hook":"...","title":"...","scenes":[{"text":"...","visual_keywords":["..."],"photo":"... or null","card":"... or null"}],"caption":"...","hashtags":["..."]}`;
  return geminiJson(prompt, ShortSchema, { system, temperature: 0.6 });
}
