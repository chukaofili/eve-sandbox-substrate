import { posix } from "node:path";

import type { SandboxConnection, SandboxPrepareContext } from "eve/sandbox/provider";

/** One of the agent's files, addressed by its path in the sandbox. */
export type SeedFile = { readonly path: string; readonly base64: string };

const WORKSPACE = "/workspace";
// eve writes skills under `$HOME`, which every sandbox image must set to /root.
const HOME = "/root";
// How eve asks a sandbox for its home directory.
const HOME_LOOKUP = `printf '%s\\n' "$HOME"`;

/**
 * Collects the agent's workspace and skill files without a sandbox, by giving
 * eve a connection that only records what it writes.
 */
export async function collectSeedFiles(
  populate: SandboxPrepareContext["populate"],
): Promise<SeedFile[]> {
  const files = new Map<string, string>();
  // eve ignores a failed home lookup, so keep the error and throw it at the end.
  let refused: Error | undefined;
  const refuse = async (): Promise<never> => {
    refused ??= new Error(
      "SubstrateSandbox can't run a prepare step. Put tools in the sandbox image.",
    );
    throw refused;
  };

  const recorder: SandboxConnection = {
    workspaceRoot: WORKSPACE,
    async spawn({ command }) {
      if (command !== HOME_LOOKUP) return refuse();
      return {
        stdout: new Blob([`${HOME}\n`]).stream(),
        stderr: new Blob([]).stream(),
        wait: async () => ({ exitCode: 0 }),
        kill: async () => {},
      };
    },
    async writeFiles({ files: written }) {
      for (const { path, content } of written) {
        files.set(posix.resolve(WORKSPACE, path), Buffer.from(content).toString("base64"));
      }
    },
    readFile: refuse,
    removePath: refuse,
    stop: async () => {},
  };

  await populate(recorder);
  if (refused) throw refused;
  return [...files].map(([path, base64]) => ({ path, base64 }));
}
