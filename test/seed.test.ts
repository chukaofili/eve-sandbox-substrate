// Needs no cluster.
import assert from "node:assert/strict";
import { test } from "node:test";

import { collectSeedFiles } from "../src/seed.js";

const base64 = (text: string) => Buffer.from(text).toString("base64");

test("collects the files eve writes, with skills under the home directory", async () => {
  const files = await collectSeedFiles(async (sandbox) => {
    const home = await sandbox.spawn({
      command: `printf '%s\\n' "$HOME"`,
      env: {},
      workingDirectory: "/workspace",
    });
    const root = (await new Response(home.stdout).text()).trim();
    await sandbox.writeFiles({
      files: [
        { path: "/workspace/notes.txt", content: Buffer.from("notes") },
        { path: `${root}/.agents/skills/review/SKILL.md`, content: Buffer.from("skill") },
      ],
    });
  });
  assert.deepEqual(files, [
    { path: "/workspace/notes.txt", base64: base64("notes") },
    { path: "/root/.agents/skills/review/SKILL.md", base64: base64("skill") },
  ]);
});

test("returns nothing when the agent has no files", async () => {
  assert.deepEqual(await collectSeedFiles(async () => {}), []);
});

test("rejects a prepare step, even when its error is ignored", async () => {
  const install = collectSeedFiles(async (sandbox) => {
    await sandbox
      .spawn({ command: "apt-get install jq", env: {}, workingDirectory: "/workspace" })
      .catch(() => {});
  });
  await assert.rejects(install, /can't run a prepare step/);
});
