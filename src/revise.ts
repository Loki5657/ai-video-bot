import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { loadSettings } from "./config";
import { callsUsed, geminiJson, setCallCap } from "./gemini";
import { countWords } from "./script/write";
import { SafetySchema, SceneSchema } from "./types";
import { fontChoices, ThemeSchema } from "./video/themes";

// Applies your feedback to a draft script: npm run revise -- --draft=<id> (feedback in the FEEDBACK env variable).
// The AI changes only what you asked for, then a check makes sure the new version is still accurate (news)
// or safe for children (kids). If the check fails, the draft is left unchanged.

const args = process.argv.slice(2);
const draft = args.find((a) => a.startsWith("--draft="))?.split("=")[1] ?? "";
const feedback = (process.env.FEEDBACK ?? "").trim();

const Scene = SceneSchema.extend({ picture: z.string().nullish() });
const Editable = z.object({
  title: z.string().max(100),
  description: z.string(),
  tags: z.array(z.string()).max(15),
  theme: ThemeSchema,
  long_scenes: z.array(Scene).min(2),
  short: z.object({ hook: z.string(), scenes: z.array(Scene).min(2), caption: z.string(), hashtags: z.array(z.string()).min(3).max(10) }),
  art_style: z.string().nullish(),
  characters: z.array(z.object({ name: z.string(), look: z.string() })).nullish(),
});

async function main(): Promise<number> {
  if (!/^[\w-]+$/.test(draft)) throw new Error("Use --draft=<id>");
  if (!feedback) throw new Error("No feedback given (FEEDBACK).");
  const file = join("drafts", draft, "script.json");
  if (!existsSync(file)) throw new Error(`${file} not found`);
  const script = JSON.parse(readFileSync(file, "utf8"));
  const settings = loadSettings(script.channel ?? "news");
  settings.language = script.language ?? settings.language; // the draft's own language
  setCallCap(6);
  const kids = script.kind === "kids";
  console.log(`\n== Revising draft ${draft} (${settings.channel}): ${script.title}\nFeedback: ${feedback}`);

  const current = {
    title: script.title, description: script.description, tags: script.tags, theme: script.theme ?? {},
    long_scenes: script.long.scenes,
    short: { hook: script.short.hook, scenes: script.short.scenes, caption: script.short.caption, hashtags: script.short.hashtags },
    ...(kids ? { art_style: script.artStyle, characters: script.characters } : {}),
  };
  const facts = (script.facts ?? []) as { claim: string }[];
  const system = `You edit video scripts for the ${kids ? "children's" : settings.kind} channel "${settings.channelName}" in ${settings.language}.
Apply the owner's feedback precisely and change NOTHING else (keep every other scene, field and word as it is).
${kids ? "Keep it gentle, original and right for ages 3-7 (no existing characters, nothing scary or unsafe)."
    : "Never add a fact, name, number, quote or date that is not in the fact list. You may reword, cut, reorder or explain."}
Scene fields: text = narration; card = short on-screen text (max 6 words, only what the narration says) or null;
${kids ? "picture = what to draw (no text in pictures); visual_keywords = backup stock-footage words."
    : "photo = a real named place/building to show (never a person) or null; visual_keywords = 2-4 stock-footage search terms in English."}
theme = on-screen text look: font from ${fontChoices(settings.language)}, text_color and box_color as #RRGGBB with strong contrast, size small|medium|large.
If the feedback asks for something the script cannot control (voice, music, speed), leave the script unchanged.`;

  const revised = await geminiJson(`${facts.length ? `Fact list:\n${facts.map((f, i) => `${i + 1}. ${f.claim}`).join("\n")}\n\n` : ""}Current script:
${JSON.stringify(current)}

Owner's feedback: """${feedback}"""

Return the complete script JSON in the same shape, with the feedback applied.`, Editable, { system, temperature: 0.4 });

  // Check the new version before keeping it.
  const text = [...revised.long_scenes, ...revised.short.scenes]
    .map((s) => `${s.text}${s.card ? ` [on screen: ${s.card}]` : ""}${s.picture ? ` [picture: ${s.picture}]` : ""}`).join("\n");
  const review = await geminiJson(kids
    ? `Review this children's video (ages 3-7) strictly. Fail it for anything violent, scary or unsafe to copy, existing or brand characters, real people, adult themes, mean jokes, wrong counting, or text in pictures. [on screen: ...] marks our own big word cards shown over the picture (allowed, like lyrics); only fail "text in pictures" when a [picture: ...] description asks the drawing itself to contain written words. One friendly line inviting viewers to watch the whole story on our channel is allowed.\nTitle: ${revised.title}\n${text}\nReturn JSON: {"passed":true|false,"issues":["..."]}`
    : `Check this news script against the fact list. Fail it if any statement, number, name, date or on-screen card is not supported by the facts, if it states guilt before a court has, or if it names private individuals.\nFacts:\n${facts.map((f) => `- ${f.claim}`).join("\n")}\nScript:\nTitle: ${revised.title}\n${text}\nReturn JSON: {"passed":true|false,"issues":["..."]}`,
  SafetySchema, { temperature: 0 });

  const log = join("drafts", draft, "history.jsonl");
  const entry = { at: new Date().toISOString(), feedback, applied: review.passed, issues: review.issues };
  appendFileSync(log, JSON.stringify(entry) + "\n");
  if (!review.passed) {
    console.error("The changed script did not pass the check, so the draft was NOT changed:");
    review.issues.forEach((i) => console.error(`  - ${i}`));
    return 2;
  }

  script.title = revised.title;
  script.description = revised.description;
  script.tags = revised.tags;
  script.theme = revised.theme;
  script.long = { wordCount: countWords(revised.long_scenes), scenes: revised.long_scenes };
  script.short = { wordCount: countWords(revised.short.scenes), ...revised.short };
  if (kids) {
    script.artStyle = revised.art_style ?? script.artStyle;
    script.characters = revised.characters ?? script.characters;
  }
  script.revisions = (script.revisions ?? 0) + 1;
  writeFileSync(file, JSON.stringify(script, null, 2));
  console.log(`Saved revision ${script.revisions}: "${script.title}" (${script.long.wordCount} + ${script.short.wordCount} words) | Model calls: ${callsUsed()}`);
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e: Error) => {
    console.error("\nFAILED:", e.message);
    process.exit(1);
  });
