import { createClient } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";

import { EnvironmentService } from "./gen/ateenv/v1alpha/env_pb.js";
import { FileSystemService, ProcessService } from "./gen/ateenv/v1alpha/guest_pb.js";

export interface SandboxRef {
  readonly id: string;
  readonly atespace: string;
}

export type Clients = ReturnType<typeof createClients>;

export function createClients(baseUrl: string) {
  const transport = createGrpcTransport({ baseUrl });
  return {
    environments: createClient(EnvironmentService, transport),
    files: createClient(FileSystemService, transport),
    processes: createClient(ProcessService, transport),
  };
}

/** ate-env-api uses these headers to pick the sandbox a request goes to. */
export function headersFor({ id, atespace }: SandboxRef) {
  return { "x-env-id": id, "x-env-atespace": atespace };
}
