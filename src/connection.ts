import { Code, ConnectError } from "@connectrpc/connect";
import { SANDBOX_AGENT_ENV, type SandboxConnection } from "eve/sandbox/provider";

import type { Clients } from "./client.js";
import { Signal } from "./gen/ateenv/v1alpha/guest_pb.js";

const WRITE_CHUNK_BYTES = 64 * 1024;

/** Runs commands and moves files in one sandbox. */
export function connect(
  { files, processes }: Clients,
  headers: Record<string, string>,
): Omit<SandboxConnection, "stop"> {
  const spawn: SandboxConnection["spawn"] = async ({
    command,
    env,
    signal,
    stdin,
    workingDirectory,
  }) => {
    signal?.throwIfAborted();
    // Without `signal`, so an abort can't leave behind a process we have no id for.
    const { processId, pid } = await processes.startProcess(
      {
        command: ["bash", "-lc", command],
        cwd: workingDirectory,
        env: { ...SANDBOX_AGENT_ENV, ...env },
        stdin: stdin ?? false,
      },
      { headers },
    );

    const kill = async () => {
      await processes.signalProcess({ processId, signal: Signal.KILL }, { headers });
    };
    const onAbort = () => void kill().catch(() => {});
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });

    const stdout = byteStream();
    const stderr = byteStream();
    const exited = (async () => {
      try {
        const output = processes.streamProcessOutput({ processId, follow: true }, { headers });
        for await (const { output: message } of output) {
          if (message.case === "stdout") stdout.write(message.value);
          else if (message.case === "stderr") stderr.write(message.value);
          else if (message.case === "exit") {
            stdout.close();
            stderr.close();
            return { exitCode: message.value.exitCode };
          }
        }
        throw new Error("The sandbox stopped sending output before the command finished.");
      } catch (error) {
        stdout.fail(error);
        stderr.fail(error);
        throw error;
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
    })();
    // Callers see this error from `wait()`. This stops Node treating it as unhandled.
    exited.catch(() => {});

    return {
      pid,
      stdout: stdout.stream,
      stderr: stderr.stream,
      ...(stdin && { stdin: inputStream(processes, processId, headers) }),
      wait: () => exited,
      kill,
    };
  };

  return {
    spawn,

    async readFile({ path, signal }) {
      const chunks: Uint8Array[] = [];
      try {
        for await (const { chunk } of files.readFile({ path }, { headers, signal })) {
          chunks.push(chunk);
        }
      } catch (error) {
        if (error instanceof ConnectError && error.code === Code.NotFound) {
          // A deleted sandbox is also "not found". Only a missing file is `null`.
          if (/^file ".*" not found$/s.test(error.rawMessage)) return null;
        }
        throw error;
      }
      return Buffer.concat(chunks);
    },

    async writeFiles({ files: entries, signal }) {
      for (const { path, content } of entries) {
        await files.writeFile(chunksOf(path, content), { headers, signal });
      }
    },

    async removePath({ path, force, recursive, signal }) {
      // `rm` alone refuses empty directories, which a non-recursive remove allows.
      const target = shellQuote(path);
      const remove = recursive
        ? `rm -r${force ? "f" : ""} -- ${target}`
        : `if [ -d ${target} ] && [ ! -L ${target} ]; then rmdir -- ${target}; else rm ${force ? "-f " : ""}-- ${target}; fi`;
      const process = await spawn({ command: remove, env: {}, signal, workingDirectory: "/" });
      const [message, { exitCode }] = await Promise.all([
        new Response(process.stderr).text(),
        process.wait(),
      ]);
      if (exitCode !== 0) {
        throw new Error(`Couldn't remove ${path}: ${message.trim() || `exit code ${exitCode}`}`);
      }
    },
  };
}

/** A byte stream that keeps whatever arrives until the caller reads it. */
function byteStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let open = true;
  const stream = new ReadableStream<Uint8Array>({
    start: (value) => void (controller = value),
    cancel: () => void (open = false),
  });
  const end = (finish: () => void) => {
    if (open) finish();
    open = false;
  };
  return {
    stream,
    write: (chunk: Uint8Array) => {
      if (open) controller.enqueue(chunk);
    },
    close: () => end(() => controller.close()),
    fail: (error: unknown) => end(() => controller.error(error)),
  };
}

function inputStream(
  processes: Clients["processes"],
  processId: string,
  headers: Record<string, string>,
) {
  const send = async (message: { data?: Uint8Array; close?: boolean }) => {
    await processes.writeProcessInput(
      (async function* () {
        yield { processId, ...message };
      })(),
      { headers },
    );
  };
  return new WritableStream<Uint8Array>({
    write: (data) => send({ data }),
    close: () => send({ close: true }),
    abort: () => send({ close: true }),
  });
}

async function* chunksOf(path: string, content: Uint8Array) {
  // An empty file still needs one message to be created.
  yield { path, chunk: content.subarray(0, WRITE_CHUNK_BYTES) };
  for (let at = WRITE_CHUNK_BYTES; at < content.length; at += WRITE_CHUNK_BYTES) {
    yield { chunk: content.subarray(at, at + WRITE_CHUNK_BYTES) };
  }
}

function shellQuote(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
