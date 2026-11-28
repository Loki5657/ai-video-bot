import { geminiJson } from "../gemini";
import { FactsSchema, type ArticleText, type Facts } from "../types";

export async function extractFacts(angle: string, articles: ArticleText[], system: string): Promise<Facts> {
  const sources = articles
    .map((a, i) => `SOURCE ${i + 1}: ${a.source}\nURL: ${a.url}\nTITLE: ${a.title}\nTEXT:\n${a.text}`)
    .join("\n\n---\n\n");

  const prompt = `${sources}

Video angle: ${angle}

List the verified facts for the script. Rules:
- Each fact must be directly supported by the source text above. Skip anything speculative.
- Prefer facts that appear in 2 or more sources. Put every supporting URL in sourceUrls.
- Give 8 to 15 facts, in the order a viewer needs to understand the story.
- Put anything uncertain or conflicting between sources in "unclear" (do not use it in the script).
Return JSON: {"facts":[{"claim":"...","sourceUrls":["..."]}],"unclear":["..."]}`;

  return geminiJson(prompt, FactsSchema, { system, temperature: 0.2 });
}
