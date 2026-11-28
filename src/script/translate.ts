import { geminiJson } from "../gemini";
import type { Settings } from "../config";
import { ShortSchema, type Facts, type ShortScript } from "../types";
import { systemPrompt } from "./prompts";

/** Rewrites an already-approved short script into another spoken language, scene by scene. */
export async function translateShort(
  short: ShortScript,
  facts: Facts,
  language: string,
  settings: Settings,
  topic: string,
): Promise<ShortScript> {
  const system = systemPrompt({ ...settings, language }, topic);
  const prompt = `Facts (for meaning only):\n${facts.facts.map((f, i) => `${i + 1}. ${f.claim}`).join("\n")}\n
Here is an approved short video script in ${settings.language}:\n${JSON.stringify(short)}\n
Rewrite it in natural, spoken ${language} for a ${language}-speaking audience on Facebook and Instagram.
- Keep EXACTLY ${short.scenes.length} scenes in the same order, each with the same meaning. Do not add or drop facts, names or numbers.
- Write numbers and dates the way a ${language} news reader would say them aloud.
- Keep "visual_keywords" and "photo" exactly as they are (English). Translate "card".
- "hook" must equal the first scene's text. Translate the caption. Hashtags: 5-8, mixing ${language} and English, without the # sign.
Return JSON: {"hook":"...","scenes":[{"text":"...","visual_keywords":["..."],"photo":"... or null","card":"... or null"}],"caption":"...","hashtags":["..."]}`;
  const out = await geminiJson(prompt, ShortSchema, { system, temperature: 0.3 });

  if (out.scenes.length !== short.scenes.length) {
    console.warn(`    warning: ${language} short has ${out.scenes.length} scenes, original has ${short.scenes.length}`);
  }
  // Keep the original footage keywords so every language version uses the same clips.
  out.scenes = out.scenes.map((s, i) => ({ ...s, visual_keywords: short.scenes[i]?.visual_keywords ?? s.visual_keywords,
    photo: short.scenes[i]?.photo ?? s.photo }));
  return out;
}
