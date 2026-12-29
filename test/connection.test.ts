// Runs against a real ate-env-api, and creates and deletes two sandboxes:
//   SUBSTRATE_ENV_URL=http://127.0.0.1:7777 SUBSTRATE_TEMPLATE=eve-base npm test
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { createClients, headersFor } from "../src/client.js";
import { connect } from "../src/connection.js";
import { EnvironmentStatus } from "../src/gen/ateenv/v1alpha/env_pb.js";

const url = process.env.SUBSTRATE_ENV_URL;
const template = process.env.SUBSTRATE_TEMPLATE;
if (!url || !template) throw new Error("Set SUBSTRATE_ENV_URL and SUBSTRATE_TEMPLATE.");
const clients = createClients(url);

const open = () => {
  const ref = { id: `test-${randomUUID()}`, atespace: "ate-env" };
  const suspend = async () => void (await clients.environments.suspendEnvironment(ref));
  return { ref, suspend, sandbox: connect(clients, headersFor(ref)) };
};
const one = open();
const two = open();
const all = [one, two];

before(async () => {
  await Promise.all(
    all.map(({ ref }) =>
      clients.environments.createEnvironment({
        ...ref,
        template: { name: template, atespace: ref.atespace },
      }),
    ),
  );
});
after(async () => {
  await Promise.all(all.map(({ ref }) => clients.environments.deleteEnvironment(ref)));
});

type Sandbox = typeof one.sandbox;
async function run(sandbox: Sandbox, command: string, env: Record<string, string> = {}) {
  const process = await sandbox.spawn({ command, env, workingDirectory: "/workspace" });
  const [stdout, stderr, { exitCode }] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.wait(),
  ]);
  return { stdout, stderr, exitCode };
}
const text = async (sandbox: Sandbox, path: string) => {
  const content = await sandbox.readFile({ path });
  return content === null ? null : new Response(content as BodyInit).text();
};
const write = (sandbox: Sandbox, path: string, content: string | Uint8Array) =>
  sandbox.writeFiles({ files: [{ path, content: Buffer.from(content) }] });

test("sandboxes can't see each other's files, and keep them when suspended", async () => {
  await write(one.sandbox, "/workspace/secret.txt", "one");
  assert.equal(await text(two.sandbox, "/workspace/secret.txt"), null);
  await one.suspend();
  const { environment } = await clients.environments.getEnvironment(one.ref);
  assert.equal(environment?.status, EnvironmentStatus.SUSPENDED);
  await one.suspend();
  assert.equal(await text(one.sandbox, "/workspace/secret.txt"), "one");
});

test("commands return their output, exit code and environment", async () => {
  assert.deepEqual(
    await run(two.sandbox, 'pwd; echo "$NAME $AI_AGENT"; echo oops >&2; exit 3', { NAME: "it's" }),
    { stdout: "/workspace\nit's eve\n", stderr: "oops\n", exitCode: 3 },
  );
});

test("large output arrives whole", async () => {
  const { stdout } = await run(two.sandbox, "head -c 5000000 /dev/zero | tr '\\0' x");
  assert.equal(stdout.length, 5_000_000);
});

test("stdin reaches the command", async () => {
  const process = await two.sandbox.spawn({
    command: "tr a-z A-Z",
    env: {},
    stdin: true,
    workingDirectory: "/workspace",
  });
  const writer = process.stdin!.getWriter();
  await writer.write(Buffer.from("hel"));
  await writer.write(Buffer.from("lo"));
  await writer.close();
  assert.equal(await new Response(process.stdout).text(), "HELLO");
});

test("aborting stops the command and its children", async () => {
  const abort = new AbortController();
  const process = await two.sandbox.spawn({
    command: "sleep 4321 & sleep 4321",
    env: {},
    signal: abort.signal,
    workingDirectory: "/workspace",
  });
  setTimeout(() => abort.abort(), 300);
  assert.equal((await process.wait()).exitCode, 137);
  const { stdout } = await run(two.sandbox, "cat /proc/[0-9]*/cmdline | tr '\\0' ' ' | grep -c 'slee[p] 4321'");
  assert.equal(stdout.trim(), "0");
});

test("files of any size can be written, read and overwritten", async () => {
  const big = Buffer.alloc(3_000_001, "abc");
  await write(two.sandbox, "/workspace/new/dir/big", big);
  const read = await two.sandbox.readFile({ path: "/workspace/new/dir/big" });
  assert.ok(big.equals(read as Uint8Array));
  await write(two.sandbox, "/workspace/new/dir/big", "");
  assert.equal(await text(two.sandbox, "/workspace/new/dir/big"), "");
  await assert.rejects(two.sandbox.readFile({ path: "/workspace/new" }));
});

test("removing follows force and recursive", async () => {
  const { sandbox } = two;
  await write(sandbox, "/workspace/gone/it's here", "x");
  await assert.rejects(sandbox.removePath({ path: "/workspace/missing" }));
  await sandbox.removePath({ path: "/workspace/missing", force: true });
  await assert.rejects(sandbox.removePath({ path: "/workspace/gone" }));
  await sandbox.removePath({ path: "/workspace/gone/it's here" });
  await sandbox.removePath({ path: "/workspace/gone" });
  await write(sandbox, "/workspace/gone/file", "x");
  await sandbox.removePath({ path: "/workspace/gone", recursive: true });
  assert.equal(await text(sandbox, "/workspace/gone/file"), null);
});

test("a missing sandbox is an error, not a missing file", async () => {
  await assert.rejects(open().sandbox.readFile({ path: "/workspace/x" }));
});
