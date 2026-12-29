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

## Set up your cluster

This package is only the client. Your cluster also has to run **ate-env-api**, the server that creates sandboxes and passes commands to them. It's part of the Agent Substrate project. You run it once per cluster, and every agent you trust can share it.

You need [Agent Substrate](https://github.com/agent-substrate/substrate) with a gVisor worker pool, its `kubectl ate` plugin, Docker, and a container registry your cluster can pull from. Run these commands from a clone of this repo.

### Build the images

This repo doesn't publish images. Build them from [`docker/Dockerfile`](docker/Dockerfile) and push them to your own registry:

```sh
export REGISTRY=registry.example.com
docker build --platform linux/amd64 --target ate-env-api -t $REGISTRY/ate-env-api:1.0.0 --push docker
docker build --platform linux/amd64 --target eve-sandbox-base -t $REGISTRY/eve-sandbox-base:1.0.0 --push docker
```

- `ate-env-api` is the server.
- `eve-sandbox-base` is the machine each chat gets. To use your own instead, see [Bring your own sandbox image](#bring-your-own-sandbox-image).

Use `linux/arm64` if your nodes are ARM. Both images are built from ate-env's source at a fixed commit, which you can change with `--build-arg ATE_ENV_COMMIT=<commit>` to match your Substrate version.

Then get the sandbox image's digest, which you need below:

```sh
docker buildx imagetools inspect $REGISTRY/eve-sandbox-base:1.0.0 --format '{{.Manifest.Digest}}'
```

### Deploy

1. Let ate-env-api through Substrate's router. Add it to the list in your Substrate Helm values, and keep what's already there:

   ```yaml
   atenetRouter:
     ingressAllowedSPIFFEIDs:
       - spiffe://cluster.local/ns/ate-env/sa/ate-env-api
   ```

2. Create the atespace that holds the sandboxes, and give ate-env-api access to it. Do this before the next step, or ate-env-api can't start:

   ```sh
   kubectl ate create atespace ate-env
   kubectl ate create access-policy -a ate-env -f examples/access-policy.yaml
   ```

3. In `examples/ate-env-api.yaml`, set your image, and replace `my-agent` with your agent's namespace and pod label. If your registry is private, add `imagePullSecrets` too. Then start ate-env-api:

   ```sh
   kubectl apply -f examples/ate-env-api.yaml
   kubectl -n ate-env rollout status deployment/ate-env-api
   ```

4. In `examples/template.yaml`, set your image and its digest. Substrate pulls this one itself, so a private registry's login goes in your Substrate setup. Then create the template:

   ```sh
   kubectl ate create actor-template -f examples/template.yaml
   ```

Your agent can now use `http://ate-env-api.ate-env.svc.cluster.local:7777` as its `url`. To reach it from your computer:

```sh
kubectl -n ate-env port-forward svc/ate-env-api 7777
```

Things to know:

- **ate-env-api doesn't check who is calling.** Anyone who can reach it and knows a sandbox's id can read, change or delete that sandbox. The NetworkPolicy in `ate-env-api.yaml` decides who gets in, so your cluster's network plugin must enforce NetworkPolicies. Never expose ate-env-api outside the cluster.
- **Sandboxes have no internet access** until you give them a Substrate egress policy.
- **Awake sandboxes share your worker pool.** Size it for the number of chats you expect at once.

## Bring your own sandbox image

The `eve-sandbox-base` image you built has bash, curl, git, jq, Node.js, Python and ripgrep. Add to it:

```dockerfile
FROM registry.example.com/eve-sandbox-base:1.0.0
RUN apt-get update && apt-get install -y ffmpeg
```

Or start from any image with `bash`. First build and push the program that runs commands for ate-env:

```sh
docker build --platform linux/amd64 --target ate-env-guest -t $REGISTRY/ate-env-guest:1.0.0 --push docker
```

Then copy it into your image:

```dockerfile
FROM python:3.14-slim
COPY --from=registry.example.com/ate-env-guest:1.0.0 /ate-env-guest /usr/local/bin/ate-env-guest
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

To release, set the version in `package.json`, then push a matching tag such as `v0.1.0`. That publishes the npm package.

## License

Apache-2.0. `proto/` and `src/gen/` come from [ate-env](https://github.com/agent-substrate/env), copyright Google LLC and the Agent Substrate Authors.
