import { geminiJson } from "../gemini";
import { CandidatesSchema, type NewsItem } from "../types";
import type { Settings } from "../config";

export interface PickedStory {
  angle: string;
  items: NewsItem[];
}

export async function pickStory(
  items: NewsItem[],
  topic: string,
  settings: Settings,
  covered: string[] = [],
): Promise<PickedStory> {
  const pool = items.slice(0, 60);
  if (pool.length < 2) throw new Error(`Only ${pool.length} fresh stories found for "${topic}". Try again later or add feeds.`);

  const list = pool
    .map((it, i) => `[${i}] (${it.source}) ${it.title} - ${it.summary.slice(0, 160)}`)
    .join("\n");

  const coveredBlock = covered.length
    ? `\nALREADY COVERED in recent videos (do NOT pick the same event again, even from new articles or a different angle; only pick a follow-up if there is a clearly major new development such as a verdict, arrest, death toll change or final decision, and say so in "why"):\n${covered.join("\n")}\n`
    : "";
  const prompt = `Topic: ${topic}. Today's headlines:\n${list}\n${coveredBlock}
Pick up to 3 candidate stories for one news video. Each candidate is a GROUP of headline numbers that report the SAME event (so it can be checked against several sources).
RULE: every group MUST contain headlines from at least ${settings.minSources} DIFFERENT sources (the name in brackets). Several headlines from the same source do not count. Only suggest events that appear under ${settings.minSources}+ different source names; if fewer than 3 exist, return fewer candidates. Never add a headline about a different event just to reach the count: every headline in a group must be about the same specific event (same place, same people, same incident). Rank the candidate with the most different sources first.
Prefer: important, new, clearly factual, interesting to a general audience. Avoid: opinion pieces, rumours, celebrity gossip, graphic violence.
Return JSON: {"candidates":[{"indexes":[numbers],"angle":"one sentence on what the video will explain","why":"short reason"}]}`;

  const { candidates } = await geminiJson(prompt, CandidatesSchema, { temperature: 0.3 });

  for (const c of candidates) {
    const group = [...new Set(c.indexes)].filter((i) => i >= 0 && i < pool.length).map((i) => pool[i]);
    const sources = new Set(group.map((g) => g.source));
    if (sources.size >= settings.minSources) {
      return { angle: c.angle, items: group.slice(0, 4) };
    }
    console.warn(`  ! skipped candidate with only ${sources.size} source(s): ${c.angle}`);
  }
  throw new Error(`No story had at least ${settings.minSources} different sources today.`);
}
