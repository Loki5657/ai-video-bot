import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Settings } from "../config";
import { callsUsed, geminiJson } from "../gemini";
import { markSeen, recentlyCovered } from "../state";
import { SafetySchema } from "../types";
import { fontChoices, ThemeSchema } from "../video/themes";
import { styleFor, VARIETY_RULES } from "./style";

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
  objects: z.array(z.string()).max(20).default([]), // the main things shown, remembered so later videos show other things
  sections: z.array(z.object({
    name: z.string().max(40), // "Verse 1", "Chorus", "Bridge", "Outro"
    kind: z.enum(["verse", "chorus", "bridge", "outro"]),
    lines: z.array(Line).min(1).max(8),
  })).min(4).max(14),
  short: z.object({ hook: z.string(), caption: z.string(), hashtags: z.array(z.string()).min(3).max(10) }),
});
export type SongPlan = z.infer<typeof SongPlanSchema>;

/** One part of the song as sent to the music AI: its name, length and lyric lines (none = instrumental). */
export interface SongSection { name: string; kind: string; duration_ms: number; lines: string[] }

const system = (s: Settings, language: string) => `You write ORIGINAL sing-along learning songs and nursery rhymes for "${s.channelName}", a YouTube channel for children aged 2 to 6.
Lyrics, description, hook and caption are in ${language}${language === "English" ? "" : ` (${language} script, simple words small children use at home; an English learning word may follow its ${language} word, e.g. "ఏనుగు - Elephant")`}; picture, motion, art_style and character looks are in English.
Rules:
- 100% original words. Never reuse or adapt lyrics of existing songs or nursery rhymes, never name real singers, bands, songs,
  albums, films, cartoon or brand characters, and no real or famous people. ONE exception: when the topic starts with
  "CLASSIC:", it names a traditional public-domain nursery rhyme (centuries old, no author's rights); then use its traditional
  public-domain words, and write any extra verses yourself in the same pattern. Never copy any modern channel's version.
- Gentle, happy and safe: nothing scary, no danger a child could copy, no mean jokes or stereotypes.
- Very simple words, short lines (3 to 8 words), a steady bouncy rhythm, lots of repetition.
- RHYME IN PAIRS (AABB) in every verse, chorus and bridge: line 1 rhymes with line 2, line 3 rhymes with line 4, on the LAST word
  of each line (e.g. red/bed, blue/shoe, sky/high, tree/see). Check every pair before answering; rewrite any line that does not rhyme.
- The learning content must be correct (letters, numbers, colours, facts) and taught clearly: say it, repeat it, sing it again.
- The CHORUS is the catchiest part: 4 short lines, the main learning words, the same words every time it comes back.
  The Short is cut from the first chorus, so the chorus alone must work as a complete mini song.
- Sing the learning items themselves (the letters, numbers, colours...): the lyric words are shown big on screen as they are
  sung, so each letter or number pops up exactly when the child hears it.
- ALPHABET songs: the chorus sings all the letters A to Z in order (e.g. "A B C D E F G" / "H I J K L M N O P" / "Q R S T U V" /
  then "W X Y Z" with your own happy ending words); letter-run lines may be longer than 8 words. The verses then give letters
  with a word each, two letters per line where needed, so that the verses together cover all 26 letters A to Z. Only the letters may follow the usual order; every other word is your own.
- picture (every line): a detailed description of the illustration for that line: setting, which characters (AT MOST 2 or 3),
  what they do, expressions. Bright and cheerful. Never any text, letters or numbers written in the picture.
- motion: what moves when the picture is animated, in one short sentence: a BIG happy action small children love (dance and
  wiggle, jump, spin round, clap, flap wings, wave both arms, bounce, peek-a-boo), never characters just standing still.
${VARIETY_RULES}`;

export async function makeKidsSong(settings: Settings, o: { date: string; dryRun: boolean; query?: string; format?: "song" | "rhyme" }): Promise<number> {
  const rhyme = o.format === "rhyme";
  // A song: English learning song, ~2 min, YouTube video + chorus Short. A rhyme: short sung nursery rhyme in the
  // channel's language, ~1 min, a vertical Short only.
  const s = rhyme
    ? { ...settings.songs, language: settings.songs.rhymeLanguage, seconds: settings.songs.rhymeSeconds, topics: settings.songs.rhymeTopics, sound: settings.songs.rhymeSound }
    : settings.songs;
  const sys = system(settings, s.language);
  const day = Math.floor(Date.now() / 86_400_000);
  const planned = rhyme ? undefined : settings.songs.plan[o.date];
  const topic = o.query?.trim() || planned || (s.topics.length ? s.topics[day % s.topics.length] : rhyme ? "a happy nursery rhyme" : "a fun learning song");
  const before = recentlyCovered(3650).slice(-60);
  console.log(`\n== ${o.date} | channel: ${settings.channel} (kids ${rhyme ? "rhyme" : "song"}) | topic: ${topic}${o.dryRun ? " | DRY RUN" : ""}`);
  // "CLASSIC: Twinkle Twinkle Little Star" = a traditional public-domain rhyme (its old words allowed); else all original.
  const classic = /^CLASSIC:/i.test(topic) ? topic.replace(/^CLASSIC:\s*/i, "").split(/[:(]/)[0].trim() : "";
  const mascots = settings.songs.mascots;

  console.log(`1/3 Writing the ${rhyme ? "rhyme" : "song"}...`);
  // 3-5 minutes (user rule): N rounds of verse + chorus (~41 s each), then an outro. Songs and rhymes alike.
  const pairs = Math.max(3, Math.min(6, Math.round((s.seconds - 15) / 41)));
  const rounds = Array.from({ length: pairs }, (_, i) => `Verse ${i + 1} (4 lines), Chorus (${i ? "same " : ""}4 lines)`).join(", ");
  // A Short-only rhyme starts with its catchiest part (the chorus) so it hooks in the first second.
  const shortOnly = rhyme && settings.songs.rhymeShortOnly;
  const structure = shortOnly
    ? `Structure (about ${s.seconds} seconds when sung, a sung nursery rhyme made as a YouTube Short): Chorus (4 lines),
Verse 1 (4 lines), Chorus (the same 4 lines again). No outro.`
    : `Structure (about ${s.seconds} seconds when sung${rhyme ? ", a sung nursery rhyme" : ""}): ${rounds},
Outro (2 lines: a happy goodbye, "sing again with us" style).
Each verse brings NEW things (never repeat a verse); the verses together cover the whole topic (e.g. all 26 letters, all the numbers).${rhyme
    ? "\nLines of 3-6 words with a strong bouncy beat that small children can clap to and repeat." : ""}`;
  const titleRule = rhyme
    ? `title: max 80 characters: "Telugu Rhymes for Kids | " + the rhyme's English name (e.g. "Elephant Song") + " (" + its ${s.language}
name, e.g. "ఏనుగు పాట") + ")". Example: "Telugu Rhymes for Kids | Elephant Song (ఏనుగు పాట)". No emojis.`
    : `title: max 70 characters, made to be found: start with what parents search ("Colors Song for Kids", "Numbers 1 to 10 Song",
"Brush Your Teeth Song"), then " | " and a catchy part, e.g. "Learn & Sing Along". No emojis.`;
  // Rhymes are bilingual (user's channel: Little Minds Telugu English): sung in Telugu, every thing named also in English.
  const bilingual = rhyme && s.language !== "English" ? `
BILINGUAL (required): the rhyme is sung in ${s.language}, and every learning word (animal, thing, colour, number, action) is sung
in ${s.language} and right after it in English, e.g. "ఏనుగు - Elephant", "చిలుక - Parrot", "ఎరుపు - Red". Every verse names at least
2 things this way and the chorus at least 2. Keep the English words simple ones a 3-year-old learns first. The rest of each line is
${s.language}. The description: 2 sentences in English for parents, then the same in ${s.language}, then the learning words as
"${s.language} - English" pairs.` : "";
  let plan = await geminiJson(`Write ${rhyme ? `an original sung nursery rhyme in ${s.language}` : "a sing-along learning song"} about: ${topic}.${bilingual}
It must be different from these earlier videos (new angle, new words, and other things shown than they did):
${before.length ? before.map((b) => `- ${b}`).join("\n") : "- (none yet)"}
${structure}
Every chorus repeats exactly the same 4 lines and the same pictures.
${titleRule}
description: 2-3 friendly sentences for parents (what the child learns), then one line listing the learning words.
tags: up to 12 search phrases parents use. characters: ${mascots.length && !rhyme
    ? `the channel's own mascots, in every song so children know them: ${mascots.map((m) => `${m.name} (${m.look})`).join("; ")};
use exactly these names and looks (1 more character only if the topic needs one)`
    : "1-3 of our own cute recurring-style characters (kids or animals)"},
each with name, name_en and a detailed fixed look so every picture draws them the same.
art_style: exactly this: "${settings.songs.artStyle || styleFor(rhyme ? "rhyme" : "song")}".
theme: on-screen lyric look: a playful bold font from ${fontChoices(s.language)}; bright colours with strong contrast.
thumbnail: picture = the characters in a big joyful close-up doing the song's main thing; text = 2-4 BIG words (e.g. "Colors Song!").
intro_picture: the opening picture (characters waving hello in the song's setting).
short: hook (max 8 words) for the Short made from the chorus, caption (max 2 sentences, for parents), 5-8 hashtags without #.
Return JSON: {"title":"...","summary":"one line: what the song teaches and how","description":"...","tags":["..."],
"theme":{"font":"...","text_color":"#RRGGBB","box_color":"#RRGGBB","size":"large"},"art_style":"...",
"characters":[{"name":"...","name_en":"...","look":"..."}],"thumbnail":{"picture":"...","text":"..."},"intro_picture":"...",
"objects":["the main things shown, e.g. fire truck, whale, balloon"],
"sections":[{"name":"Verse 1","kind":"verse","lines":[{"text":"...","picture":"...","motion":"..."}]}],
"short":{"hook":"...","caption":"...","hashtags":["..."]}}`, SongPlanSchema, { system: sys, temperature: 0.9 });
  console.log(`    "${plan.title}" | ${plan.sections.length} parts, ${plan.sections.reduce((n, x) => n + x.lines.length, 0)} lines`);

  console.log("2/3 Safety review for children...");
  const reviewOf = (p: SongPlan) => geminiJson(`Review this song video for children aged 2-6 strictly. Fail it for: anything scary or violent, unsafe behaviour
a child could copy, lyrics copied from an existing song or nursery rhyme (singing the alphabet letters or numbers in order is fine${classic
    ? `; this video is the classic "${classic}": its traditional public-domain words are allowed, a modern channel's version is not` : ""}), real singers/songs/brands/characters or famous people,
wrong facts, letters or numbers, wrong English translations of the learning words, lyrics too hard for small children, pairs of lines (1-2, 3-4) whose last words do not rhyme,
or a [picture: ...] that asks for written words in the drawing.
Title: ${p.title}\nCharacters: ${JSON.stringify(p.characters)}
${p.sections.map((x) => `[${x.name}]\n${x.lines.map((l) => `${l.text} [picture: ${l.picture}]`).join("\n")}`).join("\n")}
Return JSON: {"passed":true|false,"issues":["..."]}`, SafetySchema, { temperature: 0 });
  let review = await reviewOf(plan);
  if (!review.passed) {
    // One round: the writer fixes exactly what the reviewer found, then a fresh review.
    console.log(`    review found: ${review.issues.join(" | ").slice(0, 300)}\n    fixing and reviewing again...`);
    const fixed = await geminiJson(`Here is a kids song as JSON:\n${JSON.stringify(plan)}\n
A reviewer found these problems:\n${review.issues.map((i) => `- ${i}`).join("\n")}
Fix ALL of them, changing as little else as possible (same structure, title, characters and pictures unless a problem is in them).
Every pair of lines (1-2, 3-4) must end in real rhyming words. Return the whole song in the same JSON format.`,
      SongPlanSchema, { system: sys, temperature: 0.6 }).catch(() => null);
    if (fixed) {
      plan = fixed;
      review = await reviewOf(plan);
      console.log(`    second review: ${review.passed ? "PASSED" : "FAILED"}`);
    }
  }


  // Lengths: a short instrumental intro, then every sung line gets the same time; parts stay within the music AI's limits.
  const introMs = shortOnly ? 1200 : rhyme ? 3000 : 5000;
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
  const shortScenes = shortOnly ? scenes : scenes.filter((x) => x.section === chorus);

  const result = {
    channel: settings.channel,
    kind: "kids",
    format: rhyme ? "rhyme" : "song",
    date: o.date,
    topic,
    language: s.language,
    title: plan.title,
    description: `${plan.description}\n\n${classic ? `A classic nursery rhyme (traditional, public domain), sung and animated by Little Minds: music and pictures made with the help of AI.`
      : "An original Little Minds song: words, music and pictures made with the help of AI."}`,
    tags: plan.tags,
    theme: plan.theme,
    artStyle: plan.art_style,
    characters: plan.characters,
    thumbnail: plan.thumbnail,
    sources: [] as string[],
    // The Short is the first chorus; a Short-only rhyme is all Short (-1).
    song: { sound: s.sound, sections, shortSection: shortOnly ? -1 : chorus, maker: s.maker },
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
  markSeen([], o.date, { topic, title: plan.title,
    angle: `${plan.summary}. Characters: ${plan.characters.map((c) => c.name).join(", ")}. Shown: ${plan.objects.join(", ")}` });
  console.log(`    Saved out/${o.date}/script.json | Model calls used: ${callsUsed()}`);
  return 0;
}
