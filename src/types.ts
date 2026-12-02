import { z } from "zod";
import { ThemeSchema } from "./video/themes";

export const SceneSchema = z.object({
  text: z.string().min(5),
  visual_keywords: z.array(z.string()).min(1).max(6),
  // A real, named place/building/institution to show a real photo of (Wikimedia Commons).
  photo: z.string().nullish(),
  // Kids videos: what to draw for this scene (an AI picture), who speaks it ("narrator" or a character's name),
  // and how things move if the scene is animated.
  picture: z.string().nullish(),
  speaker: z.string().nullish(),
  motion: z.string().nullish(),
  // Short on-screen text for the scene's key number or fact.
  card: z.string().nullish().transform((v) => (v ? v.trim().slice(0, 60) : v)),
});
export type Scene = z.infer<typeof SceneSchema>;

export const CandidatesSchema = z.object({
  candidates: z
    .array(
      z.object({
        indexes: z.array(z.number().int()).min(1),
        angle: z.string(),
        why: z.string(),
      }),
    )
    .min(1)
    .max(5),
});

export const FactsSchema = z.object({
  facts: z
    .array(z.object({ claim: z.string(), sourceUrls: z.array(z.string()).min(1) }))
    .min(3),
  unclear: z.array(z.string()).default([]),
});
export type Facts = z.infer<typeof FactsSchema>;

export const OutlineSchema = z.object({
  title: z.string().max(100),
  description: z.string(),
  tags: z.array(z.string()).max(15),
  // On-screen text look for this video (font, colours), matched to the topic.
  theme: ThemeSchema,
  // 2-4 big words for the YouTube thumbnail (never the full title).
  thumbnail_text: z.string().max(40).nullish(),
  // English: the eye-catching photo the thumbnail shows (drawn by AI), e.g. a smiling farmer holding the key object.
  thumbnail_picture: z.string().max(400).nullish(),
  // Amazon India search terms for products this video is about (affiliate links); [] when none fit.
  products: z.array(z.string()).max(3).default([]),
  sections: z
    .array(z.object({ heading: z.string(), points: z.array(z.string()).min(1) }))
    .min(4)
    .max(10),
});
export type Outline = z.infer<typeof OutlineSchema>;

export const ScenesSchema = z.object({ scenes: z.array(SceneSchema).min(1) });

export const ShortSchema = z.object({
  hook: z.string(),
  title: z.string().nullish(),
  scenes: z.array(SceneSchema).min(2),
  caption: z.string(),
  hashtags: z.array(z.string()).min(3).max(15),
});
export type ShortScript = z.infer<typeof ShortSchema>;

export const SafetySchema = z.object({
  passed: z.boolean(),
  issues: z.array(z.string()).default([]),
});
export type Safety = z.infer<typeof SafetySchema>;

export interface NewsItem {
  id: string;
  title: string;
  link: string;
  source: string;
  published: Date;
  summary: string;
}

export interface ArticleText {
  url: string;
  source: string;
  title: string;
  text: string;
}

/** Everything the publisher needs, next to the video files. */
export interface PublishManifest {
  channel?: string; // config/channels/<id>.json; missing in older runs = "news"
  date: string;
  title: string;
  description: string;
  tags: string[];
  language: string;
  long?: string; // missing when only Shorts were made (--shorts-only)
  outroSeconds?: number; // length of the ending clip at the end of the long video (compilations cut it out)
  thumbnail?: string;
  shorts: Record<string, { file: string; hook: string; title?: string; caption: string; postAt?: string }>; // postAt: ISO, post not before
  products?: string[]; // Amazon search terms for affiliate links (see src/publish/affiliate.ts)
  format?: string; // kids: "song", "rhyme" or "story" (decides which get a YouTube Short: publish.youtube.shortsFor)
}
