import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Settings } from "../config";
import { callsUsed, geminiJson } from "../gemini";
import { markSeen, recentlyCovered } from "../state";
import { SafetySchema } from "../types";
import { fontChoices, ThemeSchema } from "../video/themes";

// Kids channel, song format: an ORIGINAL sing-along learning song (lyrics by the writer, music and singing by
// ElevenLabs Music at render time), shown with a picture per lyric line and big sing-along words.
// The full song (about 2 minutes) is the YouTube video; the Short is cut from its first chorus.

const Line = z.object({
  text: z.string().min(2).max(120),
  picture: z.string().min(10), // English, for the picture AI; never text in the picture
  motion: z.string().nullish(),
});
const SongPlanSchema = z.object({
  title: z.string().max(100),
  summary: z.string(),
  description: z.string(),
  tags: z.array(z.string()).max(15),
  theme: ThemeSchema,
  art_style: z.string(),
  characters: z.array(z.object({ name: z.string(), name_en: z.string().nullish(), look: z.string() })).min(1).max(3),
  thumbnail: z.object({ picture: z.string(), text: z.string().max(40) }),
  intro_picture: z.string(),
  sections: z.array(z.object({
    name: z.string().max(40), // "Verse 1", "Chorus", "Bridge", "Outro"
    kind: z.enum(["verse", "chorus", "bridge", "outro"]),
    lines: z.array(Line).min(1).max(8),
  })).min(4).max(10),
  short: z.object({ hook: z.string(), caption: z.string(), hashtags: z.array(z.string()).min(3).max(10) }),
});
export type SongPlan = z.infer<typeof SongPlanSchema>;

/** One part of the song as sent to the music AI: its name, length and lyric lines (none = instrumental). */
export interface SongSection { name: string; kind: string; duration_ms: number; lines: string[] }

const system = (s: Settings) => `You write ORIGINAL sing-along learning songs for "${s.channelName}", a YouTube channel for children aged 2 to 6.
Lyrics, title, description, tags, hook and caption are in ${s.songs.language}; picture, motion, art_style and character looks are in English.
Rules:
- 100% original words. Never reuse or adapt lyrics of existing songs or nursery rhymes, never name real singers, bands, songs,
  albums, films, cartoon or brand characters, and no real or famous people.
- Gentle, happy and safe: nothing scary, no danger a child could copy, no mean jokes or stereotypes.
- Very simple words, short lines (3 to 8 words), a steady bouncy rhythm, real rhymes, lots of repetition.
- The learning content must be correct (letters, numbers, colours, facts) and taught clearly: say it, repeat it, sing it again.
- The CHORUS is the catchiest part: 4 short lines, the main learning words, the same words every time it comes back.
- picture (every line): a detailed description of the illustration for that line: setting, which characters (AT MOST 2 or 3),
  what they do, expressions. Bright and cheerful. Never any text, letters or numbers written in the picture.
- motion: what moves if the picture is animated, in one short sentence.`;

export async function makeKidsSong(settings: Settings, o: { date: string; dryRun: boolean; query?: string }): Promise<number> {
  const s = settings.songs;
  const day = Math.floor(Date.now() / 86_400_000);
  const topic = o.query?.trim() || (s.topics.length ? s.topics[day % s.topics.length] : "a fun learning song");
  const before = recentlyCovered(3650).slice(-60);
  console.log(`\n== ${o.date} | channel: ${settings.channel} (kids song) | topic: ${topic}${o.dryRun ? " | DRY RUN" : ""}`);

  console.log("1/3 Writing the song...");
  const plan = await geminiJson(`Write a sing-along learning song about: ${topic}.
It must be different from these earlier videos (new angle, new characters, new words):
${before.length ? before.map((b) => `- ${b}`).join("\n") : "- (none yet)"}
Structure (about ${s.seconds} seconds when sung): Verse 1 (4 lines), Chorus (4 lines), Verse 2 (4 lines), Chorus (same 4 lines),
Verse 3 or Bridge (4 lines), Chorus (same 4 lines), Outro (2 lines: a happy goodbye, "sing again with us" style).
Every chorus repeats exactly the same 4 lines and the same pictures.
title: max 70 characters, made to be found: start with what parents search ("Colors Song for Kids", "Numbers 1 to 10 Song",
"Brush Your Teeth Song"), then " | " and a catchy part, e.g. "Learn & Sing Along". No emojis.
description: 2-3 friendly sentences for parents (what the child learns), then one line listing the learning words.
tags: up to 12 search phrases parents use. characters: 1-3 of our own cute recurring-style characters (kids or animals),
each with name, name_en and a detailed fixed look so every picture draws them the same.
art_style: one line, bright 3D animated cartoon still (Pixar-like), big shiny eyes, vivid colours, soft light.
theme: on-screen lyric look: a playful bold font from ${fontChoices(s.language)}; bright colours with strong contrast.
thumbnail: picture = the characters in a big joyful close-up doing the song's main thing; text = 2-4 BIG words (e.g. "Colors Song!").
intro_picture: the opening picture (characters waving hello in the song's setting).
short: hook (max 8 words) for the Short made from the chorus, caption (max 2 sentences, for parents), 5-8 hashtags without #.
Return JSON: {"title":"...","summary":"one line: what the song teaches and how","description":"...","tags":["..."],
"theme":{"font":"...","text_color":"#RRGGBB","box_color":"#RRGGBB","size":"large"},"art_style":"...",
"characters":[{"name":"...","name_en":"...","look":"..."}],"thumbnail":{"picture":"...","text":"..."},"intro_picture":"...",
"sections":[{"name":"Verse 1","kind":"verse","lines":[{"text":"...","picture":"...","motion":"..."}]}],
"short":{"hook":"...","caption":"...","hashtags":["..."]}}`, SongPlanSchema, { system: system(settings), temperature: 0.9 });
  console.log(`    "${plan.title}" | ${plan.sections.length} parts, ${plan.sections.reduce((n, x) => n + x.lines.length, 0)} lines`);

  // Lengths: a short instrumental intro, then every sung line gets the same time; parts stay within the music AI's limits.
  const introMs = 5000;
  const sung = plan.sections.reduce((n, x) => n + x.lines.length, 0);
  const perLine = Math.min(5000, Math.max(2800, Math.round((s.seconds * 1000 - introMs) / sung)));
  const sections: SongSection[] = [
    { name: "Intro", kind: "intro", duration_ms: introMs, lines: [] },
    ...plan.sections.map((x) => ({ name: x.name, kind: x.kind, lines: x.lines.map((l) => l.text),
      duration_ms: Math.min(120_000, Math.max(3000, x.lines.length * perLine + (x.kind === "chorus" ? 800 : 400))) })),
  ];

  // Scenes: the intro picture (with the title written on it), then one scene per sung line.
  const scenes = [
    { text: plan.title.split(" | ")[0], picture: plan.intro_picture, motion: "the characters wave hello and bounce to the music",
      visual_keywords: ["kids music"], section: 0, line: -1 },
    ...plan.sections.flatMap((x, si) => x.lines.map((l, li) => ({ text: l.text, picture: l.picture, motion: l.motion ?? null,
      visual_keywords: ["kids music"], section: si + 1, line: li, card: null }))),
  ];
  const chorus = sections.findIndex((x) => x.kind === "chorus");
  const shortScenes = scenes.filter((x) => x.section === chorus);

  console.log("2/3 Safety review for children...");
  const all = plan.sections.map((x) => `[${x.name}]\n${x.lines.map((l) => `${l.text} [picture: ${l.picture}]`).join("\n")}`).join("\n");
  const review = await geminiJson(`Review this song video for children aged 2-6 strictly. Fail it for: anything scary or violent, unsafe behaviour
a child could copy, lyrics copied from an existing song or nursery rhyme, real singers/songs/brands/characters or famous people,
wrong facts, letters or numbers, lyrics that do not rhyme or are too hard, or a [picture: ...] that asks for written words in the drawing.
Title: ${plan.title}\nCharacters: ${JSON.stringify(plan.characters)}\n${all}
Return JSON: {"passed":true|false,"issues":["..."]}`, SafetySchema, { temperature: 0 });

  const result = {
    channel: settings.channel,
    kind: "kids",
    format: "song",
    date: o.date,
    topic,
    language: s.language,
    title: plan.title,
    description: `${plan.description}\n\nAn original Little Minds song: words, music and pictures made with the help of AI.`,
    tags: plan.tags,
    theme: plan.theme,
    artStyle: plan.art_style,
    characters: plan.characters,
    thumbnail: plan.thumbnail,
    sources: [] as string[],
    song: { sound: s.sound, sections, shortSection: chorus },
    long: { wordCount: 0, scenes },
    short: { wordCount: 0, hook: plan.short.hook, title: plan.short.hook, scenes: shortScenes, caption: plan.short.caption, hashtags: plan.short.hashtags },
    shortTranslations: {},
    safety: { passed: review.passed, issues: review.issues, warnings: [] as string[] },
    modelCalls: callsUsed(),
  };

  console.log("3/3 Saving...");
  if (o.dryRun) {
    console.log(JSON.stringify({ title: plan.title, sections, safety: review }, null, 2));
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
  markSeen([], o.date, { topic, title: plan.title, angle: plan.summary });
  console.log(`    Saved out/${o.date}/script.json | Model calls used: ${callsUsed()}`);
  return 0;
}
