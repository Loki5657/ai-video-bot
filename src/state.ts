import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(process.cwd(), "state");
const file = join(dir, "seen.json");

interface SeenStory {
  id: string;
  url: string;
  title: string;
  date: string;
}
interface SeenFile {
  stories: SeenStory[];
}

function load(): SeenFile {
  if (!existsSync(file)) return { stories: [] };
  return JSON.parse(readFileSync(file, "utf8")) as SeenFile;
}

export function loadSeenIds(): Set<string> {
  return new Set(load().stories.map((s) => s.id));
}

export function markSeen(items: { id: string; link: string; title: string }[], date: string): void {
  const data = load();
  for (const it of items) {
    data.stories.push({ id: it.id, url: it.link, title: it.title, date });
  }
  // Keep the file small: only the last 500 entries.
  data.stories = data.stories.slice(-500);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
}
