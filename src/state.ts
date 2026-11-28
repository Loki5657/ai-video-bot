import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { channelId } from "./config";

// Each channel remembers its own stories and videos: state/<channel>/seen.json
const dir = join(process.cwd(), "state", channelId());
const file = join(dir, "seen.json");

interface SeenStory {
  id: string;
  url: string;
  title: string;
  date: string;
}
interface MadeVideo {
  date: string;
  topic: string;
  title: string;
  angle: string;
}
interface SeenFile {
  stories: SeenStory[];
  videos?: MadeVideo[];
}

function load(): SeenFile {
  if (!existsSync(file)) return { stories: [] };
  return JSON.parse(readFileSync(file, "utf8")) as SeenFile;
}

/** Headlines and video titles from the last `days` days, so the picker can avoid repeating an event. */
export function recentlyCovered(days = 14): string[] {
  const data = load();
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const lines = [
    ...(data.videos ?? []).filter((v) => v.date >= cutoff).map((v) => `${v.date} VIDEO: ${v.title} (${v.angle})`),
    ...data.stories.filter((s) => s.date >= cutoff).map((s) => `${s.date} ${s.title}`),
  ];
  return [...new Set(lines)].slice(-80);
}

export function loadSeenIds(): Set<string> {
  return new Set(load().stories.map((s) => s.id));
}

export function markSeen(
  items: { id: string; link: string; title: string }[],
  date: string,
  video?: Omit<MadeVideo, "date">,
): void {
  const data = load();
  if (video) data.videos = [...(data.videos ?? []), { date, ...video }].slice(-200);
  for (const it of items) {
    data.stories.push({ id: it.id, url: it.link, title: it.title, date });
  }
  // Keep the file small: only the last 500 entries.
  data.stories = data.stories.slice(-500);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
}
