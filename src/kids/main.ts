import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Settings } from "../config";
import { callsUsed, geminiJson } from "../gemini";
import { markSeen, recentlyCovered } from "../state";
import { SafetySchema, SceneSchema } from "../types";
import { countWords } from "../script/write";
import { fontChoices, ThemeSchema } from "../video/themes";

// Kids channel: an original story, rhyme or poem for children aged 3-7, told as a storybook video
// (an AI picture per scene, with movement). Each one must be different from everything made before.

const KidsScene = SceneSchema.extend({
  // What to draw for this scene (setting, which characters, what they do). Never text in the picture.
  picture: z.string().min(10),
});
const StorySchema = z.object({
  title: z.string().max(100),
  summary: z.string(), // one line, remembered so later videos are different
  kind: z.string(),
  moral: z.string().nullish(),
  description: z.string(),
  tags: z.array(z.string()).max(15),
  theme: ThemeSchema,
  art_style: z.string(),
  characters: z.array(z.object({ name: z.string(), look: z.string() })).min(1).max(5),
  scenes: z.array(KidsScene).min(5),
});
const ShortSchema = z.object({
  hook: z.string(),
  scenes: z.array(KidsScene).min(3),
  caption: z.string(),
  hashtags: z.array(z.string()).min(3).max(10),
});

const system = (s: Settings) => `You write ORIGINAL videos for "${s.channelName}", a YouTube channel for children aged 3 to 7. Language: ${s.language}.
Rules:
- Only your own new characters. Never existing cartoon, film, game, book or brand characters, never real or famous people, no brand names.
- Gentle and warm: no violence, nothing scary, no danger children could copy (no climbing high, playing with fire, talking to strangers as a good thing), no mean jokes or stereotypes.
- Simple words a 4-year-old understands, short sentences, a clear beginning, middle and happy ending. Show kindness, sharing, honesty, courage, curiosity.
- Rhymes and poems must really rhyme and keep a steady, sing-along rhythm. Counting/alphabet videos must be correct.
- Narration only: no stage directions, no emojis, no sound effects written out.
- picture (every scene): a detailed description of the illustration to draw: the setting, which characters are in it (by name), what they do,
  their expressions, time of day. Never any text, letters or numbers written in the picture.
- visual_keywords: 2-3 simple stock-footage words for the scene (e.g. "rabbit meadow", "starry sky"), used only if a picture fails.
- card (optional, max 5 words): big friendly on-screen text, e.g. the moral, a number being counted, or the rhyme's chorus line. Use in about 1 scene in 3.`;

export async function makeKidsScript(settings: Settings, o: { date: string; dryRun: boolean; query?: string; minutes?: number }): Promise<number> {
  const day = Math.floor(Date.now() / 86_400_000);
  const kind = settings.topics.length ? settings.topics[day % settings.topics.length] : "story";
  const idea = o.query?.trim();
  const words = o.minutes ? { min: Math.round(o.minutes * 120), max: Math.round(o.minutes * 140) } : settings.longWords; // kids voice is slower
  const before = recentlyCovered(3650).slice(-80);
  const style = settings.styleGuide ? `\nChannel style (follow it): ${settings.styleGuide}` : "";
  const cast = settings.cast.length
    ? `\nMain characters (use them as the heroes, with exactly these looks; you may add new side characters): ${settings.cast.map((c) => `${c.name}: ${c.look}`).join("; ")}`
    : "";
  console.log(`\n== ${o.date} | channel: ${settings.channel} (kids) | ${idea ? `idea: ${idea}` : `type: ${kind}`}${o.dryRun ? " | DRY RUN" : ""}`);

  console.log("1/4 Writing the story...");
  const prompt = `${idea ? `Make a video from this idea: "${idea}".` : `Make a ${kind}.`}
${style}${cast}
Length: ${words.min}-${words.max} words of narration in total, as 8 to 14 scenes (a rhyme: one verse or chorus per scene).
It must be completely different from these earlier videos (new characters, setting and plot; never a retelling):
${before.length ? before.map((b) => `- ${b}`).join("\n") : "- (none yet)"}
art_style: one line describing a consistent illustration style for every picture${settings.styleGuide ? ", following the channel style" : ""} (e.g. "bright 3D animated cartoon still, Pixar-like, big shiny eyes, vivid colours, sunny").
characters: each main character with a detailed, fixed look (species or kid, colours, clothes, size, special features) so every picture draws them the same way.
theme: on-screen text look for this video: a playful font from ${fontChoices(settings.language)}; bright, cheerful colours with strong contrast.
Return JSON: {"title":"...","summary":"one line: who, where, what happens","kind":"story|rhyme|poem|song|counting|alphabet","moral":"... or null",
"description":"2-3 friendly sentences for parents","tags":["up to 12"],"theme":{"font":"...","text_color":"#RRGGBB","box_color":"#RRGGBB","size":"large"},
"art_style":"...","characters":[{"name":"...","look":"..."}],
"scenes":[{"text":"narration","picture":"...","visual_keywords":["..."],"card":"... or null"}]}`;
  const story = await geminiJson(prompt, StorySchema, { system: system(settings), temperature: 0.9 });
  console.log(`    "${story.title}" (${story.kind}, ${countWords(story.scenes)} words, ${story.scenes.length} scenes)`);

  console.log("2/4 Writing the short version...");
  const short = await geminiJson(`Here is a kids video:\n${JSON.stringify({ title: story.title, characters: story.characters, scenes: story.scenes.map((s) => s.text) })}
Make a vertical short of the SAME ${story.kind} with the same characters: ${settings.shortWords.min}-${settings.shortWords.max} words (about 45 seconds), 4-7 scenes,
starting with a hook of at most 10 words that makes kids and parents keep watching${story.kind === "rhyme" || story.kind === "song" ? " (for a rhyme: its best verse and chorus)" : ""}.
Also a caption for parents (max 2 sentences) and 5-8 hashtags (without #).
Return JSON: {"hook":"...","scenes":[{"text":"...","picture":"...","visual_keywords":["..."],"card":"... or null"}],"caption":"...","hashtags":["..."]}`,
    ShortSchema, { system: system(settings), temperature: 0.7 });

  console.log("3/4 Safety review for children...");
  const all = [...story.scenes, ...short.scenes].map((s) => `${s.text} [picture: ${s.picture}]${s.card ? ` [on screen: ${s.card}]` : ""}`).join("\n");
  const review = await geminiJson(`Review this video for children aged 3-7 strictly. Fail it for: violence or anything scary, unsafe behaviour a child could copy,
existing copyrighted or brand characters, real or famous people, adult themes, mean jokes or stereotypes, wrong facts or counting, rhymes that do not rhyme, or text in pictures.
Title: ${story.title}\nCharacters: ${JSON.stringify(story.characters)}\n${all}
Return JSON: {"passed":true|false,"issues":["..."]}`, SafetySchema, { temperature: 0 });

  const result = {
    channel: settings.channel,
    kind: "kids",
    date: o.date,
    topic: story.kind,
    language: settings.language,
    title: story.title,
    description: `${story.description}${story.moral ? `\n\nMoral: ${story.moral}` : ""}\n\nThis video was written and illustrated with the help of AI.`,
    tags: story.tags,
    theme: story.theme,
    artStyle: story.art_style,
    characters: story.characters,
    sources: [] as string[],
    long: { wordCount: countWords(story.scenes), scenes: story.scenes },
    short: { wordCount: countWords(short.scenes), ...short },
    shortTranslations: {},
    safety: { passed: review.passed, issues: review.issues, warnings: [] as string[] },
    modelCalls: callsUsed(),
  };

  console.log("4/4 Saving...");
  if (o.dryRun) {
    console.log(JSON.stringify({ title: story.title, summary: story.summary, first: story.scenes[0]?.text, safety: review }, null, 2));
    return review.passed ? 0 : 2;
  }
  const outDir = join(process.cwd(), "out", o.date);
  mkdirSync(outDir, { recursive: true });
  if (!review.passed) {
    writeFileSync(join(outDir, "script.rejected.json"), JSON.stringify(result, null, 2));
    console.error("    Safety review FAILED. Saved as script.rejected.json. Issues:");
    review.issues.forEach((i) => console.error(`      - ${i}`));
    return 2;
  }
  writeFileSync(join(outDir, "script.json"), JSON.stringify(result, null, 2));
  markSeen([], o.date, { topic: story.kind, title: story.title, angle: story.summary });
  console.log(`    Saved out/${o.date}/script.json | Model calls used: ${callsUsed()}`);
  return 0;
}
