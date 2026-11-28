import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Asks a question in the terminal. hidden=true never shows what is typed or pasted. */
export function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // Print the question on its own line (readline clears the line it prompts on),
      // then swallow everything readline echoes back so the pasted value never shows.
      console.log(`${question}(paste it and press Enter; nothing will show)`);
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {};
    }
    rl.question(hidden ? "" : question, (answer) => {
      rl.close();
      if (hidden) console.log("  ✓ received");
      resolve(answer.trim().replace(/^"|"$/g, ""));
    });
  });
}

/** Saves a GitHub secret for this repo through the gh CLI (value goes through stdin, never printed). */
export function setSecret(name: string, value: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const gh = spawn("gh", ["secret", "set", name], { stdio: ["pipe", "inherit", "inherit"] });
    gh.on("error", (e) => reject(new Error(`gh could not start: ${e.message}`)));
    gh.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`gh secret set ${name} failed`))));
    gh.stdin.end(value);
  });
}
