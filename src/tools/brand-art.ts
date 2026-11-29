import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AiImages } from "../video/aiimages";
import { run } from "../video/exec";
import { ensureFont, resolveTheme } from "../video/themes";

/**
 * Channel art for a new channel: a profile picture (logo), a YouTube banner and a Facebook cover, each in a few
 * versions to choose from. The AI draws the picture (no text: AI text is unreliable, especially Telugu); the
 * name is written on top with a real font.
 *   npx tsx src/tools/brand-art.ts --name="కథల తోట" --tagline="Telugu Kids Stories · Rhymes · Songs" --art="..."
 */
const arg = (k: string, d = "") => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const name = arg("name", "కథల తోట");
const tagline = arg("tagline", "Telugu Kids Stories · Rhymes · Songs");
const art = arg("art", "four cute friends: a fluffy yellow duckling with a tiny blue sun hat, a round bright green frog, "
  + "a soft white bunny with a pink flower on one ear, and a chubby orange tiger cub with a green scarf");
// Letter spacing must stay 0 in the styles below: libass shapes each letter on its own when it is not, which breaks Telugu.
const only = "exactly these four characters, each drawn only once, no other animals";
const style = "bright 3D animated cartoon, Pixar-like, big shiny eyes, soft lighting, vivid cheerful colours, high detail, no text, no letters, no watermark";
const out = "out/brand";
const work = join(out, "work");
mkdirSync(work, { recursive: true });

const ai = new AiImages(join(work, "pictures"));
const font = await ensureFont(resolveTheme({ font: "Ramabhadra", text_color: "#FFFFFF", box_color: "#E8590C", size: "large" }, "Telugu", "Noto Sans Telugu"),
  join(work, "fonts"), "Noto Sans Telugu");

const filterPath = (p: string) => `'${resolve(p).replace(/:/g, "\\:").replace(/'/g, "\\'")}'`;

/** Writes the name (and optional tagline) in orange boxes on the picture, scaled to w x h. */
async function compose(picture: string, w: number, h: number, file: string, o: { size: number; y: number; tagSize?: number }) {
  const ass = join(work, `${file}.ass`);
  const tag = o.tagSize ? `Dialogue: 0,0:00:00.00,0:00:05.00,Tag,,0,0,0,,{\\pos(${w / 2},${Math.round(o.y + o.size * 1.05)})}${tagline}\n` : "";
  writeFileSync(ass, `[Script Info]
ScriptType: v4.00+
PlayResX: ${w}
PlayResY: ${h}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Name,${font.font},${o.size},&H00FFFFFF,&H00FFFFFF,&H000C59E8,&H64000000,1,0,0,0,100,100,0,0,3,${Math.round(o.size / 5)},4,5,0,0,0,1
Style: Tag,${font.font},${o.tagSize ?? 10},&H00FFFFFF,&H00FFFFFF,&H00702A12,&H64000000,1,0,0,0,100,100,0,0,3,${Math.round((o.tagSize ?? 10) / 4)},3,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:05.00,Name,,0,0,0,,{\\pos(${w / 2},${o.y})}${name}
${tag}`);
  await run("ffmpeg", ["-y", "-v", "error", "-i", picture, "-frames:v", "1", "-vf",
    `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,`
    + `ass=filename=${filterPath(ass)}:fontsdir=${filterPath(join(work, "fonts"))}:shaping=complex`, join(out, `${file}.png`)]);
  console.log(`  ${file}.png`);
}

const logoPrompts = [
  `${style}. ${art}, (${only}) happily peeking over a big open glowing storybook, close together in the centre, plain sunny garden background, square composition`,
  `${style}. ${art}, (${only}) hugging and smiling at the viewer inside a round frame of colourful flowers and leaves, centred, square composition`,
  `${style}. ${art}, (${only}) sitting together on a giant green leaf in a magical flower garden, golden sunlight, centred, square composition`,
];
const bannerPrompts = [
  `${style}. Wide panoramic magical story garden with a rainbow and soft clouds; ${art} (${only}) play on the far left and far right edges; `
    + `the centre is open bright sky with nothing in it`,
  `${style}. Wide panoramic sunny meadow with flowers, a small river and a storybook house; ${art} (${only}) wave from the left and right sides; `
    + `the middle is empty soft blue sky`,
];

console.log("Drawing pictures...");
for (const [i, p] of logoPrompts.entries()) {
  const pic = await ai.draw(p, 100 + i, 1024, 1024);
  if (!pic) { console.warn(`  logo ${i + 1}: picture failed`); continue; }
  await compose(pic, 800, 800, `profile-picture-${i + 1}`, { size: 120, y: 650 });
}
for (const [i, p] of bannerPrompts.entries()) {
  const pic = await ai.draw(p, 200 + i, 1344, 768);
  if (!pic) { console.warn(`  banner ${i + 1}: picture failed`); continue; }
  // YouTube shows only the middle 1546 x 423 on every device: the name stays inside it.
  await compose(pic, 2560, 1440, `youtube-banner-${i + 1}`, { size: 170, y: 680, tagSize: 64 });
  await compose(pic, 1640, 624, `facebook-cover-${i + 1}`, { size: 120, y: 280, tagSize: 46 });
}
console.log(`Pictures made: ${ai.count}${ai.paid ? ` (${ai.paid} on Replicate, about $${(ai.paid * 0.003).toFixed(2)})` : ""}`);
