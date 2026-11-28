import { geminiJson } from "../gemini";
import type { Settings } from "../config";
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

export async function writeOutline(angle: string, facts: Facts, system: string): Promise<Outline> {
  const prompt = `Facts you may use:\n${factsBlock(facts)}\n
Video angle: ${angle}
Plan a YouTube explainer of 8-10 minutes. Return JSON:
{"title":"clear, honest, under 90 characters, no clickbait lies","description":"2-3 sentence summary","tags":["up to 12 tags"],"sections":[{"heading":"...","points":["what this section covers, using only the facts"]}]}
Use 6 to 8 sections: a hook/intro, the main story in logical order, why it matters, what happens next, and a short wrap-up.`;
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
    const prev = scenes.slice(-2).map((s) => s.text).join(" ");
    const prompt = `Facts you may use:\n${factsBlock(facts)}\n
Full outline (for context): ${JSON.stringify(outline.sections)}
Write the narration ONLY for these sections: ${JSON.stringify(chunk)}
Target about ${perSection * chunk.length} words in total (about ${perSection} per section).
${c === 0 ? "Start with a strong hook in the first sentence." : `Continue smoothly from: "${prev}"`}
${c === chunks.length - 1 ? "End with a short wrap-up that invites viewers to subscribe. Mention that sources are in the description." : "Do not wrap up yet."}
Split the narration into scenes of 25-45 words each. Return JSON: {"scenes":[{"text":"...","visual_keywords":["..."]}]}`;
    const res = await geminiJson(prompt, ScenesSchema, { system, temperature: 0.6 });
    scenes.push(...res.scenes);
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
Write a vertical short video of ${settings.shortWords.min}-${settings.shortWords.max} words of narration in total (about 45-55 seconds).
Structure: a hook of at most 12 words that makes people keep watching, then the key facts, then a one-line ending.
The first scene's text must be exactly the hook. Scenes are 1-2 sentences each.
Also write a caption (max 2 sentences) and 5-8 hashtags (without the # sign).
Return JSON: {"hook":"...","scenes":[{"text":"...","visual_keywords":["..."]}],"caption":"...","hashtags":["..."]}`;
  return geminiJson(prompt, ShortSchema, { system, temperature: 0.6 });
}
