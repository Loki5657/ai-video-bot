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
