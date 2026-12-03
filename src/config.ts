import "dotenv/config";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const SettingsSchema = z.object({
  language: z.string(),
  channelName: z.string(),
  // What this channel makes: "news" (daily news stories), "awareness" (explainers on a rotating list of
  // public-interest topics, built from recent articles), "kids" (stories, poems and rhymes for children).
  kind: z.enum(["news", "awareness", "kids"]).default("news"),
  // awareness/kids: subjects to rotate through, one per day.
  topics: z.array(z.string()).default([]),
  // Awareness channels: find today's REAL, trending subject first. News searches (last `hours`), plus Google Trends India
  // items whose words match `trendWords`; the story covered by the most sources wins. Nothing fresh -> the topics rotation.
  trending: z.object({
    queries: z.array(z.string()).default([]),
    trendWords: z.string().default(""), // regex, e.g. "farm|kisan|crop"
    hours: z.number().default(72),
    focus: z.string().default(""), // what "best" means when picking, e.g. "most useful for Telugu farmers"
  }).nullish(),
  // kids: the look and format every video follows (learned from reference videos you like).
  styleGuide: z.string().default(""),
  // kids: recurring main characters (our own), used in every story so kids recognise them. Empty = new characters each time.
  cast: z.array(z.object({ name: z.string(), look: z.string() })).default([]),
  // kids: original sing-along learning songs instead of stories (music and singing by ElevenLabs Music, key ELEVENLABS_API_KEY).
  songs: z.object({
    enabled: z.boolean().default(false),
    language: z.string().default("English"),
    seconds: z.number().min(30).max(300).default(120), // full song length; the Short is cut from its chorus
    maker: z.enum(["ace-step", "elevenlabs"]).default("ace-step"), // ACE-Step on Replicate (~$0.13/song) or ElevenLabs (paid plan)
    // Rhymes: short sung nursery rhymes (a vertical Short only), in the channel's own language.
    rhymeLanguage: z.string().default("Telugu"),
    rhymeSeconds: z.number().min(20).max(300).default(55),
    // true: the rhyme is a Short only (Chorus, Verse, Chorus, ~40 s, every picture animated), no long video.
    // Kids plan from 2026-12-03 (owner: "1 long + 3 Shorts a day, views first").
    rhymeShortOnly: z.boolean().default(false),
    // Kids songs: the channel's own characters in every song (children recognise and look for them) and one bright look.
    mascots: z.array(z.object({ name: z.string(), look: z.string() })).default([]),
    artStyle: z.string().default(""), // empty = a different look each day (src/kids/style.ts)
    // Songs: more Shorts from the same song, one per later verse (verse 2 + chorus, verse 3 + chorus...), each posted
    // later that day at these India times (e.g. ["12:30", "16:30"]).
    moreShortsAt: z.array(z.string().regex(/^\d{2}:\d{2}$/)).default([]),
    // false: songs are made as Shorts only (no long video). Owner's plan from 2026-12-03: 6 Shorts a day, views first.
    longVideo: z.boolean().default(true),
    rhymeTopics: z.array(z.string()).default([]),
    rhymeSound: z.string().default("cheerful Indian children's nursery rhyme, sweet clear female vocal, light tabla, flute and bells, bouncy simple melody, 100 BPM, sing-along"),
    topics: z.array(z.string()).default([]),           // rotated one per day
    plan: z.record(z.string()).default({}),            // "YYYY-MM-DD" -> song topic for that day (tests, special days); wins over the rotation
    sound: z.string().default("happy upbeat children's pop song, bright clear female lead vocal with a children's choir on the chorus, ukulele, xylophone, hand claps, bouncy bass, 112 BPM, very catchy simple melody, sing-along"),
  }).default({}),
  // Shorts/Reels made from each video (kids: a teaser, the best moment, the lesson).
  shortsPerVideo: z.number().int().min(1).max(3).default(1),
  // Daily run time as a GitHub cron in UTC (e.g. "30 0 * * *" = 06:00 IST); "" = only when you start it.
  schedule: z.string().default(""),
  // Kids: several daily videos of different kinds, each at its own time (UTC cron); "from" = first day (India date).
  // Daily or weekday times (UTC cron, last field "*" or days like "1-5", "0,6"); format: kids only (song / rhyme / story).
  schedules: z.array(z.object({ cron: z.string(), format: z.enum(["song", "rhyme", "story", "stickman"]).optional(), from: z.string().optional() })).default([]),
  // Its accounts' GitHub secrets start with this, e.g. "KIDS_" -> KIDS_YT_REFRESH_TOKEN, KIDS_FB_PAGE_ID.
  // The news channel uses "" (the original YT_REFRESH_TOKEN, FB_PAGE_ID ...).
  secretPrefix: z.string().regex(/^([A-Z0-9]+_)?$/).default(""),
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
      // "sarvam": Sarvam AI Bulbul, natural Indian-language voices (needs SARVAM_API_KEY; about Rs 15-30 per 10,000 characters).
      tts: z.enum(["edge", "google", "sarvam"]).default("edge"),
      // Burn the narration into the picture as subtitles. Off by default so the platforms can
      // translate/dub the video (their own captions follow the new language; burned text would not).
      burnCaptions: z.boolean().default(false),
      // Big text boxes for a scene's key fact (e.g. "Let's count!"); false = no boxes.
      cards: z.boolean().default(true),
      // Small sign in the corner at the end of every video; "" turns it off.
      cta: z.string().default("LIKE  ·  SHARE  ·  SUBSCRIBE"),
      // The same sign at the end of Shorts/Reels: send viewers to the full video.
      shortCta: z.string().default("FULL VIDEO ON YOUTUBE"),
      voices: z
        .record(
          z.string(),
          z.object({
            languageCode: z.string(),
            name: z.string().optional(), // Google voice name
            edgeVoice: z.string().optional(), // Edge voice name, e.g. "te-IN-MohanNeural"
            sarvamSpeaker: z.string().optional(), // Sarvam voice, e.g. "tarun_te_narration" (bulbul:v4-flash) or "rahul" (bulbul:v3)
            sarvamTemperature: z.number().min(0.01).max(1).optional(), // higher = more expressive (default 0.6)
            speakingRate: z.number().default(1),
          }),
        )
        .default({}),
      // Kids: a different voice for each character, in the order the characters are listed (narrator = voices.<language>).
      characterVoices: z.record(z.string(), z.array(z.object({ edgeVoice: z.string(), pitch: z.string().optional(), speakingRate: z.number().default(1) }))).default({}),
      // Kids: turn the AI pictures into real animated clips with a paid video model (needs FAL_KEY); max clips per run (cost control).
      maxAnimatedClips: z.number().int().min(0).default(0),
      // Kinds of kids video where EVERY picture is animated (no still pictures at all), e.g. ["song", "rhyme"].
      animateAllFor: z.array(z.string()).default([]),
      // Kids songs/rhymes: the Shorts get their own tall (9:16) animated pictures that fill the phone screen with
      // nothing cut off (owner's rule 2026-12-03), instead of the wide picture over a blurred copy.
      tallShorts: z.boolean().default(false),
      // "480p" (cheapest, ~$0.05 a clip on Replicate) or "720p" (~$0.11).
      animationResolution: z.enum(["480p", "720p"]).default("480p"),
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
      // Where the daily automatic run posts (e.g. only Facebook and Instagram while YouTube uploads stay private
      // until the YouTube API audit; those you upload by hand).
      // false: post only the first Short of each video (one Reel a day); true: every Short ("English-2", ...).
      allShorts: z.boolean().default(false),
      autoPublishTo: z.array(z.enum(["youtube", "facebook", "instagram"])).default(["youtube", "facebook", "instagram"]),
      // The channel's own pages; each post links to the OTHER platforms so viewers can find them.
      links: z.object({ youtube: z.string(), facebook: z.string(), instagram: z.string() }).partial().default({}),
      // Amazon India Associates tracking ID (e.g. "farmtechi-21"). Set = each video's products get affiliate links.
      affiliate: z.object({ amazonTag: z.string().default("") }).default({}),
      youtube: z
        .object({
          uploadLong: z.boolean().default(true),
          shortLanguages: z.array(z.string()).default([]),
          // Kids: which kinds of video also get a YouTube Short (the others' Shorts go to Facebook/Instagram only).
          shortsFor: z.array(z.string()).default(["song", "rhyme", "story"]),
          // Days (0 = Sunday, India time) a kind of video gets no YouTube Short: all channels in one Google project share
          // ~6 uploads a day, and compilation days have one upload more. E.g. {"rhyme": [0, 3]}.
          shortsSkipDays: z.record(z.array(z.number().int().min(0).max(6))).default({}),
          privacy: z.enum(["public", "unlisted", "private"]).default("public"),
        })
        .default({}),
      facebook: z.object({ languages: z.array(z.string()).default([]) }).default({}),
      instagram: z.object({ languages: z.array(z.string()).default([]) }).default({}),
    })
    .default({}),
});
export type Settings = z.infer<typeof SettingsSchema> & { channel: string };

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

/**
 * Channels: config/channels/<id>.json holds what is different for that channel (name, kind, voice,
 * language, schedule, publishing...). Anything not given there comes from config/settings.json.
 * The channel is chosen with --channel=<id> or the CHANNEL environment variable (default "news").
 */
export function channelId(): string {
  const arg = process.argv.find((a) => a.startsWith("--channel="))?.split("=")[1];
  const id = (arg || process.env.CHANNEL || "news").trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`Bad channel name "${id}" (use letters, numbers and -)`);
  return id;
}

export const listChannels = (): string[] => {
  const dir = join(process.cwd(), "config", "channels");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort() : [];
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** Objects are merged key by key; arrays and values from `over` replace those in `base`. */
function merge(base: Obj, over: Obj): Obj {
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(v) && isObj(base[k]) ? merge(base[k] as Obj, v) : v;
  return out;
}

export function loadSettings(id = channelId()): Settings {
  const file = join("channels", `${id}.json`);
  if (!existsSync(join(process.cwd(), "config", file))) {
    throw new Error(`No channel "${id}". Channels: ${listChannels().join(", ") || "(none)"} (config/channels/)`);
  }
  const merged = merge(readJson("settings.json") as Obj, readJson(file) as Obj);
  return { ...SettingsSchema.parse(merged), channel: id };
}

/** GitHub secret / env name for this channel's account, e.g. secretName("FB_PAGE_ID") -> "KIDS_FB_PAGE_ID". */
export const secretName = (base: string, s: Pick<Settings, "secretPrefix"> = loadSettings()) => `${s.secretPrefix}${base}`;
export const loadFeeds = (): Feeds => FeedsSchema.parse(readJson("feeds.json"));
