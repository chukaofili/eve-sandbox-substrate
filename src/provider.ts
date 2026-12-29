import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";

import { Code, ConnectError } from "@connectrpc/connect";
import type { SandboxSession } from "eve/sandbox";
import {
  defineSandboxProvider,
  SandboxSessionGoneError,
  type SandboxConnection,
  type SandboxIdleTimeoutOption,
  type SandboxProvider,
} from "eve/sandbox/provider";

import { createClients, headersFor, type SandboxRef } from "./client.js";
import { connect } from "./connection.js";

export interface SubstrateOptions extends SandboxIdleTimeoutOption {
  /** The ate-env-api address. Defaults to the `SUBSTRATE_ENV_URL` environment variable. */
  readonly url?: string;
  /** The Substrate actor template new sandboxes start from. It decides the image, CPU and memory. */
  readonly template: string;
  /** The Substrate atespace that holds the template and the sandboxes. Defaults to `ate-env`. */
  readonly atespace?: string;
}

/** What `eve build` saves for new sandboxes: their template and the agent's files. */
type Artifact = {
  readonly template: string;
  readonly files: readonly { readonly path: string; readonly base64: string }[];
};

// eve reads skills from `$HOME`, which every sandbox image must set to /root.
const SEED_TARGETS = { workspace: "/workspace", skills: "/root/.agents/skills" };

/** Gives each chat its own Agent Substrate sandbox, through ate-env. */
export const SubstrateSandbox: SandboxProvider<SubstrateOptions, undefined, SandboxSession> = defineSandboxProvider({
  name: "substrate",
  environment(options: SubstrateOptions) {
    const atespace = options.atespace ?? "ate-env";

    // Read the address on first use, so builds don't need it.
    let cached: ReturnType<typeof createClients> | undefined;
    const clients = () => {
      const url = options.url ?? process.env.SUBSTRATE_ENV_URL;
      if (!url) {
        throw new Error("Set the `url` option or SUBSTRATE_ENV_URL to the ate-env-api address.");
      }
      return (cached ??= createClients(url));
    };

    // Substrate names have a length limit, so hash the session id.
    const refFor = (sessionId: string): SandboxRef => ({
      atespace,
      id: `eve-${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}`,
    });

    // Suspending a sandbox that is already suspended does nothing.
    const suspend = async (ref: SandboxRef, signal?: AbortSignal) => {
      try {
        await clients().environments.suspendEnvironment(ref, { signal });
      } catch (error) {
        if (!isCode(error, Code.NotFound)) throw error;
      }
    };

    const open = (ref: SandboxRef): SandboxConnection => ({
      ...connect(clients(), headersFor(ref)),
      stop: () => suspend(ref),
    });

    return {
      // The template's image holds the tools. This only collects the agent's
      // files, so a `prepare` callback on the environment never runs.
      async prepare(ctx): Promise<Artifact> {
        const directory = await ctx.resourcesDirectory();
        if (!ctx.isEmpty && directory === undefined) {
          throw new Error("SubstrateSandbox can't run a prepare step. Put tools in the sandbox image.");
        }
        return {
          template: options.template,
          files: directory === undefined ? [] : await readSeedFiles(directory),
        };
      },

      async start(ctx, _options: undefined, artifact) {
        const ref = refFor(ctx.session.id);
        try {
          await clients().environments.createEnvironment({
            ...ref,
            template: { name: artifact.template, atespace },
          });
        } catch (error) {
          // The chat already has its sandbox.
          if (!isCode(error, Code.AlreadyExists)) throw error;
        }
        const connection = open(ref);
        if (artifact.files.length > 0) {
          await connection.writeFiles({
            files: artifact.files.map(({ path, base64 }) => ({
              path,
              content: Buffer.from(base64, "base64"),
            })),
          });
        }
        return { connection, state: { id: ref.id, atespace: ref.atespace } };
      },

      async resume(_ctx, _artifact, state) {
        try {
          await clients().environments.getEnvironment(state);
        } catch (error) {
          if (!isCode(error, Code.NotFound)) throw error;
          throw new SandboxSessionGoneError(`Substrate sandbox "${state.id}" is gone.`);
        }
        // The first request wakes a suspended sandbox.
        return open(state);
      },

      async onSessionIdle(ctx, state, { signal }) {
        await suspend(state ?? refFor(ctx.session.id), signal);
      },

      async onSessionEnd(ctx, state, { signal }) {
        try {
          await clients().environments.deleteEnvironment(state ?? refFor(ctx.session.id), { signal });
        } catch (error) {
          if (!isCode(error, Code.NotFound)) throw error;
        }
      },
    };
  },
});

function isCode(error: unknown, code: Code) {
  return error instanceof ConnectError && error.code === code;
}

/** Reads the agent's workspace and skill files, addressed by their path in the sandbox. */
async function readSeedFiles(directory: string) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const source = join(entry.parentPath, entry.name);
        const [kind, ...rest] = relative(directory, source).split(sep);
        const root = SEED_TARGETS[kind as keyof typeof SEED_TARGETS];
        if (!root) throw new Error(`Unexpected agent file ${source}`);
        return {
          path: posix.join(root, ...rest),
          base64: (await readFile(source)).toString("base64"),
        };
      }),
  );
}
