# eve-sandbox-substrate

An [eve](https://eve.dev) sandbox provider for [Agent Substrate](https://github.com/agent-substrate/substrate). Each chat gets its own sandbox. It's suspended when the chat goes quiet, woken with its files when the chat comes back, and deleted when the chat ends.

```
your agent → this package → ate-env-api → Substrate → one sandbox per chat
```

It talks to Substrate through [ate-env](https://github.com/agent-substrate/env), which is alpha, so expect changes.

## Use it

```sh
npm install @chukaofili/eve-sandbox-substrate
```

```ts
// agent/sandbox.ts
import { SubstrateSandbox } from "@chukaofili/eve-sandbox-substrate";
import { defineSandbox } from "eve/sandbox";

export const environment = SubstrateSandbox.environment({
  template: "eve-base",
  url: "http://ate-env-api.ate-env.svc.cluster.local:7777",
});

export default defineSandbox(() => environment.open());
```

| Option | What it does | Default |
| --- | --- | --- |
| `template` | The Substrate actor template sandboxes start from. It sets the image, CPU and memory. | Required |
| `url` | The ate-env-api address. | `SUBSTRATE_ENV_URL` |
| `atespace` | The atespace that holds the template and the sandboxes. | `ate-env` |
| `idleTimeoutMs` | How long a quiet chat keeps its sandbox awake. `false` never suspends it. | 5 minutes |

eve's `prepare` option isn't supported. Put tools in the sandbox image instead.

## What your cluster needs

1. Agent Substrate, with a gVisor worker pool. Every awake sandbox uses a share of its workers, so size it for the chats you expect.
2. ate-env-api, from `ghcr.io/chukaofili/ate-env-api`. Its service account needs the `editor` role on the `ate-env` atespace **before it starts**, and on any other atespace you use. See [ate-env's docs](https://github.com/agent-substrate/env) for deploying it.
3. An actor template. Start from [`examples/template.yaml`](examples/template.yaml).

**ate-env-api doesn't check who is calling.** Anyone who can reach it and knows a sandbox's id can read, change or delete that sandbox. Use a NetworkPolicy that admits only agents you trust:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: ate-env-api
  namespace: ate-env
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: ate-env-api
  policyTypes: ["Ingress"]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: my-agent
          podSelector:
            matchLabels:
              app: my-agent
      ports:
        - port: 7777
```

## Bring your own sandbox image

`ghcr.io/chukaofili/eve-sandbox-base` has bash, curl, git, jq, Node.js, Python and ripgrep. Add to it:

```dockerfile
FROM ghcr.io/chukaofili/eve-sandbox-base:0.1.0
RUN apt-get update && apt-get install -y ffmpeg
```

Or start from any image with `bash`, and copy in the program that runs commands for ate-env:

```dockerfile
FROM python:3.14-slim
COPY --from=ghcr.io/chukaofili/ate-env-guest:0.1.0 /ate-env-guest /usr/local/bin/ate-env-guest
RUN mkdir -p /workspace
ENV HOME=/root
WORKDIR /workspace
CMD ["ate-env-guest", "-workspace", "/"]
```

`/workspace`, `HOME=/root` and `-workspace /` are required. Then create a template that points to your image by digest, and pass its name as `template`.

## Develop

```sh
npm install
npm run typecheck
npm run build
```

The tests need a real ate-env-api. They create two sandboxes and delete them again:

```sh
SUBSTRATE_ENV_URL=http://127.0.0.1:7777 SUBSTRATE_TEMPLATE=eve-base npm test
```

`proto/` is copied from ate-env at the commit in [`docker/Dockerfile`](docker/Dockerfile). When you update one, update the other and run `npm run generate`.

To release, set the version in `package.json`, then push a matching tag such as `v0.1.0`. That publishes the three images and the npm package.

## License

Apache-2.0. `proto/` and `src/gen/` come from [ate-env](https://github.com/agent-substrate/env), copyright Google LLC and the Agent Substrate Authors.
