import { geminiJson } from "../gemini";
import type { Settings } from "../config";
import { SafetySchema, type Facts, type Safety, type Scene, type ShortScript } from "../types";
import { countWords } from "./write";

export interface SafetyResult {
  passed: boolean;
  issues: string[];
  warnings: string[];
}

export async function checkScripts(
  topic: string,
  facts: Facts,
  longScenes: Scene[],
  short: ShortScript,
  sourceCount: number,
  settings: Settings,
  system: string,
): Promise<SafetyResult> {
  const issues: string[] = [];
  const warnings: string[] = [];

  // Deterministic checks (no API call).
  if (sourceCount < settings.minSources) issues.push(`Only ${sourceCount} source(s); need ${settings.minSources}.`);

  const longWords = countWords(longScenes);
  if (longWords < settings.longWords.min * 0.85) warnings.push(`Long script is short: ${longWords} words (target ${settings.longWords.min}-${settings.longWords.max}).`);
  if (longWords > settings.longWords.max * 1.2) warnings.push(`Long script is long: ${longWords} words.`);

  const shortWords = countWords(short.scenes);
  if (shortWords < settings.shortWords.min * 0.8 || shortWords > settings.shortWords.max * 1.25) {
    warnings.push(`Short script is ${shortWords} words (target ${settings.shortWords.min}-${settings.shortWords.max}).`);
  }

  const allText = [...longScenes, ...short.scenes].map((s) => `${s.text} ${s.card ?? ""}`).join(" ");
  if (topic === "crime") {
    const factText = facts.facts.map((f) => f.claim).join(" ").toLowerCase();
    // Check sentence by sentence and skip careful disclaimers such as
    // "innocent until proven guilty" or "he has not been convicted".
    const negation = /\b(not|no|never|until|innocent|unless|yet to be|n't)\b|n't\b/;
    const sentences = allText.toLowerCase().split(/(?<=[.!?])\s+/);
    for (const word of ["guilty", "convicted", "murderer", "criminal mastermind"]) {
      if (factText.includes(word)) continue;
      const bad = sentences.find((s) => s.includes(word) && !negation.test(s));
      if (bad) issues.push(`Crime script uses "${word}", which is not in the verified facts: "${bad.slice(0, 160)}"`);
    }
  }

  // Second-pass review by the model.
  const prompt = `Verified facts:\n${facts.facts.map((f) => `- ${f.claim}`).join("\n")}\n
LONG SCRIPT:\n${longScenes.map((s) => s.text + (s.card ? ` [on screen: ${s.card}]` : "")).join(" ")}\n
SHORT SCRIPT:\n${short.scenes.map((s) => s.text + (s.card ? ` [on screen: ${s.card}]` : "")).join(" ")}\n
Review the scripts strictly. Fail them (passed=false) if ANY of these is true:
1. A claim, number, date or quote is not supported by the verified facts.
2. A private individual is named, or a person is called guilty/criminal without a court ruling in the facts.
3. It contains medical, legal or financial advice, hate, or graphic violence.
List each problem in "issues" (empty list if none).
Return JSON: {"passed":true|false,"issues":["..."]}`;
  const review: Safety = await geminiJson(prompt, SafetySchema, { system, temperature: 0.1 });
  if (!review.passed) issues.push(...review.issues.map((i) => `Reviewer: ${i}`));

  return { passed: issues.length === 0, issues, warnings };
}
