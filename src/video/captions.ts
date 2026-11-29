export interface CaptionStyle {
  width: number;
  height: number;
  font: string;
  fontSize: number;
  /** ASS alignment: 2 = bottom centre, 5 = middle centre. */
  alignment: number;
  marginV: number;
  wordsPerLine: number;
  /** Fact card colours (ASS &H00BBGGRR) and size multiplier; default white on blue. */
  cardText?: string;
  cardBox?: string;
  cardScale?: number;
  /** Narration captions colours (ASS); default white text with a black outline. */
  capText?: string;
  capOutline?: string;
}

const ts = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = (s % 60).toFixed(2).padStart(5, "0");
  return `${h}:${String(m).padStart(2, "0")}:${sec}`;
};

const escape = (t: string) => t.replace(/\\/g, "\\\\").replace(/[{}]/g, "").replace(/\n/g, " ");

function header(st: CaptionStyle): string {
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${st.width}
PlayResY: ${st.height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${st.font},${st.fontSize},${st.capText ?? "&H00FFFFFF"},&H00FFFFFF,${st.capOutline ?? "&H00000000"},&H80000000,1,0,0,0,100,100,0,0,1,${Math.round(st.fontSize / (st.capOutline ? 9 : 12))},2,${st.alignment},60,60,${st.marginV},1
Style: Cta,${st.font},${Math.round(st.fontSize * 0.6)},&H00FFFFFF,&H00FFFFFF,&H000000FF,&H00000000,1,0,0,0,100,100,0,0,3,${Math.round(st.fontSize / 6)},0,9,40,40,${Math.round(st.height * (st.height > st.width ? 0.13 : 0.05))},1
Style: Card,${st.font},${Math.round(st.fontSize * 1.25 * (st.cardScale ?? 1))},${st.cardText ?? "&H00FFFFFF"},&H00FFFFFF,${st.cardBox ?? "&H00C06A1D"},&H00000000,1,0,0,0,100,100,0,0,3,${Math.round(st.fontSize / 4)},0,8,80,80,${Math.round(st.height * (st.height > st.width ? 0.16 : 0.08))},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
}

/**
 * Captions for one scene: the narration is split into short lines shown one after another,
 * each timed in proportion to its length so it roughly follows the voice.
 */
export function sceneCaptions(text: string, seconds: number, st: CaptionStyle): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += st.wordsPerLine) lines.push(words.slice(i, i + st.wordsPerLine).join(" "));
  const totalChars = lines.reduce((n, l) => n + l.length, 0) || 1;

  let t = 0;
  const events = lines.map((line) => {
    const len = (line.length / totalChars) * seconds;
    const ev = `Dialogue: 0,${ts(t)},${ts(t + len)},Default,,0,0,0,,${escape(line)}`;
    t += len;
    return ev;
  });
  return header(st) + events.join("\n") + "\n";
}

/**
 * Everything written on one scene: an optional fact card (big text in a blue box near the top,
 * for the scene's key number or fact) and, if captions are on, the narration lines.
 * Captions are off by default so YouTube/Facebook/Instagram can translate the video:
 * their own captions follow the translated voice, burned-in text would not.
 */
export function sceneText(o: { text: string; seconds: number; style: CaptionStyle; captions: boolean; card?: string; cta?: string }): string {
  const base = o.captions ? sceneCaptions(o.text, o.seconds, o.style) : header(o.style);
  const card = o.card?.trim() ? `Dialogue: 1,${ts(0)},${ts(o.seconds + 1)},Card,,0,0,0,,${escape(o.card.trim())}\n` : "";
  return base + card + (o.cta?.trim() ? ctaEvent(o.cta, o.seconds + 1, o.style) : "");
}

/**
 * The "like, share, subscribe" sign: a small red box in the top-right corner for the last 6 seconds of the
 * video's final scene, popping in gently so it does not cover the picture or the captions.
 */
export function ctaEvent(text: string, seconds: number, st: CaptionStyle): string {
  const start = Math.max(0, seconds - 6);
  const pop = "{\\fad(300,200)\\fscx70\\fscy70\\t(0,250,\\fscx100\\fscy100)}";
  return `Dialogue: 2,${ts(start)},${ts(seconds)},Cta,,0,0,0,,${pop}${escape(text.trim())}\n`;
}

/** A single big caption shown for the whole clip (used for the thumbnail title), in the card box when `boxed`. */
export function titleCaption(text: string, seconds: number, st: CaptionStyle, boxed = false): string {
  if (!boxed) return header(st) + `Dialogue: 0,${ts(0)},${ts(seconds)},Default,,0,0,0,,${escape(text)}\n`;
  // Card style, but centred on screen.
  return header(st) + `Dialogue: 0,${ts(0)},${ts(seconds)},Card,,0,0,0,,{\\an5}${escape(text)}\n`;
}
