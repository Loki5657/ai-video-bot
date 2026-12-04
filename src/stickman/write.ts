import { z } from "zod";
import type { Settings } from "../config";
import { geminiJson } from "../gemini";
import type { Facts } from "../types";

// FarmTechi stickman Shorts (owner's plan from 2026-12-03: FarmTechi = stickman Shorts only, 2 a day). A farmer
// (orange head towel) asks, an agriculture expert (green cap) explains today's real farm news with its numbers,
// drawn and moved by code (scripts/stickman/stickman.py, free). Only facts checked from the news articles are used.

export const BACKGROUNDS = ["sky", "hot", "dry", "green", "night"] as const;
export const PROPS = ["sun", "heat", "thermo", "cloud", "rain", "noRain", "bars", "wheat", "wheatDry", "millets", "pulses", "drop", "money",
  "paddy", "sacks", "tractor", "phone", "bug", "cotton"] as const;
export const POSES = ["idle", "talk", "point", "pointL", "worried", "happy", "shrug", "think"] as const;

const SceneSchema = z.object({
  say: z.string().min(5).max(260),
  big: z.string().min(2).max(30),
  caption: z.string().max(70).nullish(),
  bg: z.enum(BACKGROUNDS),
  props: z.array(z.enum(PROPS)).max(2),
  bars: z.array(z.object({ value: z.number(), label: z.string().max(16) })).nullish(),
  barsUnit: z.string().max(6).nullish(),
  farmer: z.enum(POSES).nullish(), // the farmer's pose; null = not in this scene
  expert: z.enum(POSES).nullish(), // the expert's pose; null = not in this scene
  speaker: z.enum(["farmer", "expert"]),
});
const StorySchema = z.object({
  title: z.string().min(10).max(95),
  caption_points: z.array(z.string().max(140)).min(3).max(6),
  question: z.string().max(120),
  hashtags: z.array(z.string()).min(3).max(8),
  tags: z.array(z.string()).max(12),
  scenes: z.array(SceneSchema).min(6).max(9),
});
export type StickmanStory = z.infer<typeof StorySchema>;

/** Writes the story (Telugu), then lays out who stands where (fixed spots that never overlap the props or text). */
export async function writeStickman(angle: string, facts: Facts, settings: Settings, system: string) {
  const factList = facts.facts.map((f, i) => `${i + 1}. ${f.claim}`).join("\n");
  const story = await geminiJson(`Write a ${settings.language} stickman explainer YouTube Short (45-55 seconds) for ${settings.channelName},
a channel for farmers in Andhra Pradesh and Telangana.

TODAY'S STORY: ${angle}
CHECKED FACTS (use ONLY these; never add a number, name or claim that is not here):
${factList}

Two characters: "farmer" (a village farmer, asks what every farmer wonders) and "expert" (an agriculture expert who explains).
Scenes (6-9), in this order:
1. HOOK (farmer speaks): a surprising, worried or curious question about the news, in the first 2 seconds. No greeting.
2-N. The expert explains the facts that matter most to a farmer: what happened, the numbers, who gets it / who is hit, what to do now.
   The farmer may react in 1-2 of them (short).
LAST. Expert: one practical tip, then ask viewers a question for the comments, then "ఫార్మ్ టెక్కీ ని సబ్స్క్రైబ్ చేసి బెల్ బటన్ నొక్కండి!"
   (subscribe + bell, so they get the next news first).

Each scene:
- say: what is spoken, in simple spoken ${settings.language} like village farmers talk (short sentences, 8-22 words). Write numbers as
  words (e.g. "పదమూడు శాతం", "ఇరవై వేల కోట్లు") so the voice reads them right. Total spoken words: 85-105 (the Short must
  stay under 58 seconds: Instagram refused a 67-second one).
- big: 2-5 words shown huge at the top: the key fact with its number in digits (e.g. "వర్షం 13% తక్కువ", "₹6,000 జమ").
- caption: one short supporting line in ${settings.language} (digits allowed, English names allowed), or null.
- bg: one of ${BACKGROUNDS.join(", ")} matching the mood (hot = heat, dry = drought, green = good crops/schemes, night = late news).
- props: 0-2 animated drawings from: ${PROPS.join(", ")} (bars = two numbers compared: then give "bars": [{value, label}, {value, label}]
  with the two real numbers from the facts and short ${settings.language} labels, and "barsUnit": "%" or "" or "₹").
  Pick props that SHOW the fact (money/phone for payments, paddy/sacks for paddy procurement, bug for pests, tractor for machines...).
- farmer / expert: the pose of each one in the scene, or null when they are not in it. Poses: ${POSES.join(", ")}
  (worried, think, shrug for problems; happy for good news; talk, point, pointL for explaining).
- speaker: who says the line ("farmer" or "expert"); that character must be in the scene.

Also:
- title: max 90 characters: English search words first (what farmers search, e.g. "PM Kisan 21st Installment"), then " | " and a
  short catchy ${settings.language} line. No emojis, no clickbait claims beyond the facts.
- caption_points: 3-6 short ${settings.language} bullet points with the key facts and numbers.
- question: the comment question in ${settings.language}.
- hashtags: 3-8 (no #), English and ${settings.language} mixed; tags: up to 12 English YouTube search tags.
Return ONLY JSON: {"title","caption_points","question","hashtags","tags","scenes":[{"say","big","caption","bg","props","bars",
"barsUnit","farmer","expert","speaker"}]}`, StorySchema, { system, temperature: 0.7 });
  return story;
}

const RIGHT_SIDE = new Set<string>(["money", "phone", "drop", "sacks", "tractor", "bug"]);

/** The renderer's story.json: fixed, tested spots (two people at 0.32 / 0.68, one at 0.42, small expert next to a bar chart). */
export function toRenderStory(s: StickmanStory, voice: string) {
  return {
    voice,
    rate: "+12%", // ~50-55 s Shorts (the first automatic one ran 65 s at +6%)
    scenes: s.scenes.map((sc) => {
      const bars = sc.props.includes("bars") && (sc.bars?.length ?? 0) >= 2;
      // Objects drawn at the right side: at most one per scene (two piled up behind the expert in tests).
      const side = sc.props.filter((p) => RIGHT_SIDE.has(p)).slice(0, 1);
      const props = bars ? ["bars"] : [...sc.props.filter((p) => p !== "bars" && !RIGHT_SIDE.has(p)), ...side].slice(0, 2);
      const people = [
        ...(sc.farmer || sc.speaker === "farmer" ? [{ char: "farmer", pose: sc.farmer ?? "talk" }] : []),
        ...(sc.expert || sc.speaker === "expert" ? [{ char: "expert", pose: sc.expert ?? "talk" }] : []),
      ];
      const who = bars
        ? [{ char: sc.speaker, x: 0.5, pose: "point", scale: 0.72, y: 0.86 }]
        : people.length === 2
          ? side.length ? [{ ...people[0], x: 0.22 }, { ...people[1], x: 0.52, look: -1 }] : [{ ...people[0], x: 0.32 }, { ...people[1], x: 0.68, look: -1 }]
          : [{ ...people[0], x: side.length ? 0.36 : 0.42 }];
      return { say: sc.say, big: sc.big, caption: sc.caption ?? undefined, bg: sc.bg, props, who, speaker: sc.speaker,
        ...(bars ? { bars: sc.bars!.slice(0, 2), barsUnit: sc.barsUnit ?? "" } : {}) };
    }),
  };
}
