import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadSettings } from "../config";
import { accessToken } from "../publish/youtube";
import { AiImages, seedFrom } from "../video/aiimages";
import { kidsPoster, photoPoster } from "../video/poster";
import { assColour } from "../video/themes";
import { ensureFont, resolveTheme } from "../video/themes";

/**
 * A new eye-catching thumbnail for a video from its draft (kids: a cartoon poster; other channels: an AI photo
 * poster), and (with --video) set it on the video already on YouTube.
 *   npx tsx src/tools/thumbnail.ts --draft=RUN_ID --text="1 to 10 లెక్కలు!" [--picture="..."] [--video=YOUTUBE_ID]
 */
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const draft = arg("draft");
if (!draft) throw new Error("--draft=RUN_ID is needed");
const script = JSON.parse(readFileSync(join("drafts", draft, "script.json"), "utf8")) as {
  title: string; language: string; theme?: unknown; artStyle?: string; characters?: { name: string; name_en?: string | null; look: string }[];
  thumbnail?: { picture?: string | null; text?: string | null } | null;
};
const settings = loadSettings();
const work = join("out", "thumb-work");
const out = join("out", "youtube-thumbnail.jpg");
mkdirSync(work, { recursive: true });
const fallbackFont = settings.video.fonts[script.language] ?? "Noto Sans";
const theme = await ensureFont(resolveTheme(script.theme as never, script.language, fallbackFont), join(work, "fonts"), fallbackFont);

const text = arg("text") ?? script.thumbnail?.text ?? script.title.split(/\s+/).slice(0, 4).join(" ");
const ok = settings.kind !== "kids"
  ? await photoPoster({ ai: new AiImages(join(work, "pictures")), text, font: theme.font, fontsDir: join(work, "fonts"), workDir: work, out,
    picture: arg("picture") ?? script.thumbnail?.picture ?? `a happy, proud Indian farmer in a lush green field, close-up (video: ${script.title})`,
    seed: seedFrom(script.title), channelName: settings.channelName, accent: assColour(theme.boxColor) })
  : await kidsPoster({ ai: new AiImages(join(work, "pictures")), artStyle: script.artStyle ?? "bright 3D animated cartoon",
  characters: script.characters ?? [], picture: arg("picture") ?? script.thumbnail?.picture,
  text: arg("text") ?? script.thumbnail?.text ?? script.title.split(/\s+/).slice(0, 4).join(" "),
  font: theme.font, fontsDir: join(work, "fonts"), workDir: work, out, seed: seedFrom(script.title) });
if (!ok) throw new Error("Could not draw the thumbnail picture");
console.log(`Thumbnail: ${out}`);

const video = arg("video");
if (video) {
  const res = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(video)}`, {
    method: "POST", headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "image/jpeg" }, body: readFileSync(out),
  });
  if (!res.ok) throw new Error(`YouTube did not accept the thumbnail: ${res.status} ${(await res.text()).slice(0, 200)}`);
  console.log(`Set on https://youtu.be/${video}`);
}
