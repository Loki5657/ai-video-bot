import type { Settings } from "../config";

/** Kids channel: stories, poems and rhymes (being built). */
export async function makeKidsScript(_s: Settings, _o: { date: string; dryRun: boolean; query?: string; minutes?: number }): Promise<number> {
  throw new Error("Kids videos are not built yet.");
}
