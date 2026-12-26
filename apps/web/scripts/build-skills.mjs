// Writes src/lib/agent/skillBodies.ts from agent-skills/<name>/SKILL.md (Agent Skills format: agentskills.io).
// Run `npm run skills` after editing a SKILL.md. A test fails when the two differ.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../agent-skills/", import.meta.url));
export function readSkills() {
  return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().map((dir) => {
    const text = readFileSync(`${root}${dir}/SKILL.md`, "utf8");
    const m = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/.exec(text);
    if (!m) throw new Error(`${dir}/SKILL.md has no front matter`);
    const field = (k) => new RegExp(`^${k}:\\s*(.+)$`, "m").exec(m[1])?.[1].trim();
    if (field("name") !== dir) throw new Error(`${dir}/SKILL.md: name must be ${dir}`);
    return { id: dir.replaceAll("-", "_"), description: field("description") ?? "", body: m[2].trim() };
  });
}
export const render = (skills) =>
  `// Written by scripts/build-skills.mjs from agent-skills/*/SKILL.md. Edit those files, then run \`npm run skills\`.\n` +
  `export const SKILL_BODIES: Record<string, { description: string; body: string }> = ${JSON.stringify(Object.fromEntries(skills.map(({ id, ...s }) => [id, s])), null, 2)};\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(new URL("../src/lib/agent/skillBodies.ts", import.meta.url), render(readSkills()));
