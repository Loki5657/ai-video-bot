import "dotenv/config";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const SettingsSchema = z.object({
  language: z.string(),
  channelName: z.string(),
  topicsByWeekday: z.record(z.string(), z.string()),
  maxStoryAgeHours: z.number(),
  minSources: z.number(),
  longWords: z.object({ min: z.number(), max: z.number() }),
  shortWords: z.object({ min: z.number(), max: z.number() }),
  maxGeminiCallsPerRun: z.number(),
  aiDisclosure: z.string(),
  video: z
    .object({
      // Extra languages the short is rewritten into (e.g. "Telugu"); the long video stays in `language`.
      shortTranslations: z.array(z.string()).default([]),
      // Google Cloud TTS voice per language. Leave out `name` to let Google pick its default voice.
      // "edge": free Microsoft Edge read-aloud voices (no key; unofficial service).
      // "google": Google Cloud Text-to-Speech (needs GOOGLE_TTS_API_KEY and billing).
      tts: z.enum(["edge", "google"]).default("edge"),
      // Burn the narration into the picture as subtitles. Off by default so the platforms can
      // translate/dub the video (their own captions follow the new language; burned text would not).
      burnCaptions: z.boolean().default(false),
      voices: z
        .record(
          z.string(),
          z.object({
            languageCode: z.string(),
            name: z.string().optional(), // Google voice name
            edgeVoice: z.string().optional(), // Edge voice name, e.g. "te-IN-MohanNeural"
            speakingRate: z.number().default(1),
          }),
        )
        .default({}),
      // Caption font per language (must be installed; the workflow installs Noto fonts).
      fonts: z.record(z.string(), z.string()).default({}),
      // Stock footage is searched with this word first ("India temple"), then without it.
      footageRegion: z.string().default(""),
      // Stock clips with any of these tags are never used (they would look out of place in news).
      avoidFootageTags: z
        .array(z.string())
        .default([
          "concert", "party", "nightclub", "disco", "dj", "dance", "wedding", "bikini", "beach party", "music festival",
          "car interior", "dashboard", "christmas", "halloween", "usa", "american flag", "america", "united states",
          "flag", "logo", "brand", "advertising", "sexy", "erotic", "dollar", "dollars", "usd", "euro", "euros",
        ]),
    })
    .default({}),
  publish: z
    .object({
      // false: videos wait for you to review them and run the "Publish videos" workflow.
      // true: the daily run posts them right after rendering.
      autoPublish: z.boolean().default(false),
      youtube: z
        .object({
          uploadLong: z.boolean().default(true),
          shortLanguages: z.array(z.string()).default([]),
          privacy: z.enum(["public", "unlisted", "private"]).default("public"),
        })
        .default({}),
      facebook: z.object({ languages: z.array(z.string()).default([]) }).default({}),
      instagram: z.object({ languages: z.array(z.string()).default([]) }).default({}),
    })
    .default({}),
});
export type Settings = z.infer<typeof SettingsSchema>;

const FeedsSchema = z.record(
  z.string(),
  z.object({
    keywords: z.array(z.string()).default([]),
    feeds: z.array(z.object({ name: z.string(), url: z.string().url() })),
  }),
);
export type Feeds = z.infer<typeof FeedsSchema>;

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), "config", file), "utf8"));
}

export const loadSettings = (): Settings => SettingsSchema.parse(readJson("settings.json"));
export const loadFeeds = (): Feeds => FeedsSchema.parse(readJson("feeds.json"));
