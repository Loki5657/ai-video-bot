import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Settings } from "../config";
import { callsUsed, geminiJson } from "../gemini";
import { markSeen, recentlyCovered } from "../state";
import { SafetySchema, SceneSchema } from "../types";
import { countWords } from "../script/write";
import { fontChoices, ThemeSchema } from "../video/themes";
import { styleFor, VARIETY_RULES } from "./style";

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
  // The YouTube thumbnail: what it shows (English, for the picture AI) and its 2-4 big words.
  thumbnail: z.object({ picture: z.string(), text: z.string().max(40) }).nullish(),
  characters: z.array(z.object({ name: z.string(), name_en: z.string().nullish(), look: z.string() })).min(1).max(5),
  scenes: z.array(KidsScene).min(5),
});
const PlanSchema = StorySchema.omit({ scenes: true }).extend({
  chapters: z.array(z.object({ title: z.string(), happens: z.string() })).min(2).max(10),
});
const ScenesOnly = z.object({ scenes: z.array(KidsScene).min(2) });
const ShortsSchema = z.object({
  shorts: z.array(z.object({
    hook: z.string(),
    scenes: z.array(z.object({ speaker: z.string().nullish(), text: z.string().min(3), from_scene: z.number().int(), card: z.string().nullish() })).min(3),
    caption: z.string(),
    hashtags: z.array(z.string()).min(3).max(10),
  })).min(1),
});

const system = (s: Settings) => `You write ORIGINAL videos for "${s.channelName}", a YouTube channel for children aged 3 to 7.
LANGUAGE: everything viewers hear or read is in ${s.language}${s.language === "English" ? "" : ` (in ${s.language} script, simple spoken ${s.language} that small children use at home; English words only where the channel style asks for them, e.g. the English learning words, and the English search words at the start of the title)`}:
title, summary, description, tags, narration text, character names and speaker names, card, hook, caption and hashtags.
Only the drawing notes stay in English for the picture AI: art_style, each character's look and name_en, picture and motion.
Rules:
- Only your own new characters. Never existing cartoon, film, game, book or brand characters, never real or famous people, no brand names.
- Gentle and warm: no violence, nothing scary, no danger children could copy (no climbing high, playing with fire, talking to strangers as a good thing), no mean jokes or stereotypes.
- Simple words a 4-year-old understands, short sentences, a clear beginning, middle and happy ending. Show kindness, sharing, honesty, courage, curiosity.
- Rhymes and poems must really rhyme and keep a steady, sing-along rhythm. Counting/alphabet videos must be correct.
- Narration only: no stage directions, no emojis, no sound effects written out.
- picture (every scene): a detailed description of the illustration to draw: the setting, which characters are in it (by name; AT MOST 2 or 3
  characters per picture, the ones that matter in that moment, even if more are in the story), what they do,
  their expressions, time of day. Never any text, letters or numbers written in the picture.
- visual_keywords: 2-3 simple stock-footage words for the scene (e.g. "rabbit meadow", "starry sky"), used only if a picture fails.
- Tell it like a cartoon episode: mix narrator scenes with dialogue scenes. speaker = "narrator", or a character's name when that
  character says the line in first person (1-2 short, lively sentences, no "he said"). Every character speaks at least twice.
- motion (every scene): what moves if the picture is animated, in one short sentence (e.g. "the four friends dig in the sand and laugh, waves roll in").
- card (optional, max 5 words): big friendly on-screen text, e.g. the moral, a number being counted, or the rhyme's chorus line. Use in about 1 scene in 3.
- Think like a 4-year-old watching: fun sound words (boing! splash! yay!), questions to the viewer ("Can you count with me?"),
  repeat the learning word 2-3 times, a small surprise or silly moment in every chapter.
${VARIETY_RULES}`;

export async function makeKidsScript(settings: Settings, o: { date: string; dryRun: boolean; query?: string; minutes?: number }): Promise<number> {
  const day = Math.floor(Date.now() / 86_400_000);
  const kind = settings.topics.length ? settings.topics[day % settings.topics.length] : "story";
  const idea = o.query?.trim();
  // Words per spoken minute in the kids voice: Telugu words are long, so far fewer fit in a minute than English.
  const perMinute = settings.language === "Telugu" ? { min: 75, max: 88 } : { min: 120, max: 140 };
  const words = o.minutes ? { min: Math.round(o.minutes * perMinute.min), max: Math.round(o.minutes * perMinute.max) } : settings.longWords;
  const before = recentlyCovered(3650).slice(-80);
  const style = settings.styleGuide ? `\nChannel style (follow it): ${settings.styleGuide}` : "";
  const cast = settings.cast.length
    ? `\nMain characters (use them as the heroes, with exactly these looks; you may add new side characters): ${settings.cast.map((c) => `${c.name}: ${c.look}`).join("; ")}`
    : "";
  console.log(`\n== ${o.date} | channel: ${settings.channel} (kids) | ${idea ? `idea: ${idea}` : `type: ${kind}`}${o.dryRun ? " | DRY RUN" : ""}`);

  // 1. Plan: title, characters, art style and chapters (one connected story).
  const long = words.max > 600;
  console.log(`1/5 Planning the ${long ? "episode" : "story"}...`);
  const plan = await geminiJson(`${idea ? `Make a video from this idea: "${idea}".` : `Make a ${kind}.`}
${style}${cast}
Total length: ${words.min}-${words.max} words of narration${long ? ", so plan one big, exciting story with a clear goal, twists, a funny moment, a brave moment and a happy ending" : ""}.
${idea
    // The owner's own idea always wins: keep its characters, place and plot even if an earlier video was similar.
    ? `Follow this idea exactly: keep its characters, its place and what happens in it. Do not change the plot. Earlier videos, only so you can word it freshly (still follow the idea even if it matches one of them):`
    : `It must be completely different from these earlier videos (new characters, setting and plot; never a retelling):`}
${before.length ? before.map((b) => `- ${b}`).join("\n") : "- (none yet)"}
art_style: exactly this (today's look; every video has its own, this overrides any look in the channel style): "${styleFor("story")}".
characters: each main character with name (as said in the story), name_en (the same name in English letters, used in pictures) and a detailed,
fixed look in English (species or kid, colours, clothes, size, special features) so every picture draws them the same way.
In picture descriptions, call characters by name_en.
chapters: ${long ? "6 to 8" : "3 or 4"} chapters in order, each with what happens in it.
theme: on-screen text look for this video: a playful font from ${fontChoices(settings.language)}; bright, cheerful colours with strong contrast.
title: at most 70 characters, made to be found: start with the English words parents search for (e.g. "Counting 1 to 10 for Kids",
"ABC Song", "Floating and Sinking for Kids"), then " | " and a short, catchy ${settings.language} part.
thumbnail: an eye-catching YouTube thumbnail like top kids channels: "picture" (English, for the drawing AI): the 1-3 main characters
in a big close-up doing the most exciting thing of the video (e.g. holding up fruits and counting on fingers), big joyful faces looking
at the viewer; "text": 2-4 BIG words that make a child want to click, in ${settings.language} (digits or one English learning word allowed,
e.g. "1 to 10 లెక్కలు!"), never the full title.
Return JSON: {"title":"...","summary":"one line: who, where, what happens","kind":"story|rhyme|poem|song|counting|alphabet","moral":"... or null",
"description":"2-3 friendly sentences for parents","tags":["up to 12"],"theme":{"font":"...","text_color":"#RRGGBB","box_color":"#RRGGBB","size":"large"},
"art_style":"...","thumbnail":{"picture":"...","text":"..."},"characters":[{"name":"...","name_en":"...","look":"..."}],"chapters":[{"title":"...","happens":"..."}]}`,
    PlanSchema, { system: system(settings), temperature: 0.9 });
  console.log(`    "${plan.title}" (${plan.kind}, ${plan.chapters.length} chapters)`);

  // 2. Write the chapters, a few at a time, each part continuing from the last.
  console.log("2/5 Writing the chapters...");
  const parts = Math.max(1, Math.ceil(words.max / 450));
  const per = Math.ceil(plan.chapters.length / parts);
  const scenes: z.infer<typeof KidsScene>[] = [];
  for (let i = 0; i < plan.chapters.length; i += per) {
    const chunk = plan.chapters.slice(i, i + per);
    const target = Math.round(((words.min + words.max) / 2) * (chunk.length / plan.chapters.length));
    const prev = scenes.slice(-2).map((x) => x.text).join(" ");
    const part = await geminiJson(`Story: "${plan.title}". Characters: ${JSON.stringify(plan.characters)}. Art style: ${plan.art_style}
All chapters: ${JSON.stringify(plan.chapters)}
Write ONLY these chapters now: ${JSON.stringify(chunk)}
About ${target} words, as scenes of 20-35 words (one picture each, so a new picture every few sentences).
${prev ? `Continue smoothly from: "${prev}"` : "Start with a hook that makes kids want to keep watching."}
${i + per >= plan.chapters.length ? `End happily${plan.moral ? ` and say the lesson simply: ${plan.moral}` : ""}, then invite kids to watch the next story.` : "Do not end the story yet."}
Return JSON: {"scenes":[{"speaker":"narrator or a character's name","text":"...","picture":"...","motion":"...","visual_keywords":["..."],"card":"... or null"}]}`,
      ScenesOnly, { system: system(settings), temperature: 0.8 });
    // The writer often gives half the length asked for: one pass to make the chapters longer (more happens, not padding).
    const got = countWords(part.scenes);
    if (got < target * 0.8) {
      console.log(`    chapters ${i + 1}-${i + chunk.length} are short (${got}/${target} words), making them longer...`);
      const longer = await geminiJson(`Story: "${plan.title}". Characters: ${JSON.stringify(plan.characters)}. Art style: ${plan.art_style}
These scenes tell chapters ${JSON.stringify(chunk)} of the story:
${JSON.stringify(part)}
They are ${got} words but must be about ${target} words. Rewrite them as about ${Math.round(target / 27)} scenes of 20-35 words, same order,
same opening and ending. Add length with MORE STORY, not padding: what the characters see, say and feel, a small surprise or funny moment,
the children repeating and practising the key learning words, and questions to the viewer ("Can you count with me?").
Return JSON: {"scenes":[{"speaker":"narrator or a character's name","text":"...","picture":"...","motion":"...","visual_keywords":["..."],"card":"... or null"}]}`,
        ScenesOnly, { system: system(settings), temperature: 0.8 }).catch(() => null);
      if (longer && countWords(longer.scenes) > got) part.scenes = longer.scenes;
    }
    scenes.push(...part.scenes);
    console.log(`    chapters ${i + 1}-${i + chunk.length}: ${countWords(part.scenes)} words, ${part.scenes.length} scenes`);
  }
  const story = { ...plan, scenes };
  console.log(`    total: ${countWords(scenes)} words, ${scenes.length} scenes`);

  // 3. Shorts for Instagram / Facebook / YouTube Shorts, cut from the story (they reuse its pictures).
  const count = Math.max(1, settings.shortsPerVideo);
  console.log(`3/5 Writing ${count} short${count > 1 ? "s" : ""}...`);
  const kinds = ["a teaser of the beginning that stops at an exciting moment and ends with one friendly line: watch the whole story on our channel",
    "the funniest or most exciting moment of the story", "the lesson of the story, told through its best moment"];
  const shortsRaw = await geminiJson(`Here is a kids story, scene by scene (number: narration | picture):
${scenes.map((x, n) => `${n + 1}: ${x.text} | ${x.picture}`).join("\n")}
Make ${count} vertical short video${count > 1 ? "s" : ""}, each ${settings.shortWords.min}-${settings.shortWords.max} words (about 45 seconds), 4-7 scenes:
${kinds.slice(0, count).map((k, n) => `${n + 1}. ${k}`).join("\n")}
Each starts with a hook of at most 10 words. For every scene give from_scene = the number of the story scene whose picture fits it.
Each also has a caption for parents (max 2 sentences) and 5-8 hashtags (without #).
Keep the characters' own lines where they fit (speaker = the character's name, else "narrator").
Return JSON: {"shorts":[{"hook":"...","scenes":[{"speaker":"narrator","text":"...","from_scene":1,"card":"... or null"}],"caption":"...","hashtags":["..."]}]}`,
    ShortsSchema, { system: system(settings), temperature: 0.7 });
  const shorts = shortsRaw.shorts.slice(0, count).map((sh) => ({
    ...sh,
    scenes: sh.scenes.map((x) => {
      const src = scenes[Math.min(Math.max(x.from_scene, 1), scenes.length) - 1];
      return { text: x.text, card: x.card ?? null, picture: src.picture, motion: src.motion, speaker: x.speaker ?? "narrator",
        visual_keywords: src.visual_keywords, photo: null };
    }),
  }));
  const short = shorts[0];

  console.log("4/5 Safety review for children...");
  const all = [...story.scenes, ...shorts.flatMap((x) => x.scenes)].map((x) => `${x.text} [picture: ${x.picture}]${x.card ? ` [on screen: ${x.card}]` : ""}`).join("\n");
  const review = await geminiJson(`Review this video for children aged 3-7 strictly. Fail it for: violence or anything scary, unsafe behaviour a child could copy,
existing copyrighted or brand characters, real or famous people, adult themes, mean jokes or stereotypes, wrong facts or counting, rhymes that do not rhyme, or text in pictures. [on screen: ...] marks our own big word cards shown over the picture (allowed, like lyrics); only fail "text in pictures" when a [picture: ...] description asks the drawing itself to contain written words. One friendly line inviting viewers to watch the whole story on our channel is allowed.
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
    thumbnail: story.thumbnail ?? null,
    chapters: story.chapters,
    sources: [] as string[],
    long: { wordCount: countWords(story.scenes), scenes: story.scenes },
    short: { wordCount: countWords(short.scenes), ...short },
    moreShorts: shorts.slice(1).map((x) => ({ wordCount: countWords(x.scenes), ...x })),
    shortTranslations: {},
    safety: { passed: review.passed, issues: review.issues, warnings: [] as string[] },
    modelCalls: callsUsed(),
  };

  console.log("5/5 Saving...");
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
  markSeen([], o.date, { topic: story.kind, title: story.title, angle: `${story.summary}. Characters: ${story.characters.map((c) => c.name_en || c.name).join(", ")}` });
  console.log(`    Saved out/${o.date}/script.json | Model calls used: ${callsUsed()}`);
  return 0;
}
