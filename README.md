<div align="center">

# eve-sandbox-substrate

**The [Agent Substrate](https://github.com/agent-substrate/substrate) sandbox provider for [eve](https://eve.dev). Give every chat with your AI agent its own sandbox on Kubernetes.**

[![CI](https://github.com/chukaofili/eve-sandbox-substrate/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/chukaofili/eve-sandbox-substrate/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache_2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5_24-339933.svg)](https://nodejs.org)

[Get started](#get-started) · [Options](#options) · [Custom images](#use-your-own-sandbox-image) · [Security](#security) · [Troubleshooting](#troubleshooting)

</div>

---

This package connects [eve](https://eve.dev), Vercel's open-source agent framework, to [Agent Substrate](https://github.com/agent-substrate/substrate), which runs isolated gVisor sandboxes on your own Kubernetes cluster.

- **Separate:** each chat has its own files and processes.
- **Cheap when idle:** a quiet chat's sandbox is suspended, and wakes with its files when the chat comes back.
- **Cleaned up:** when a chat ends, its sandbox is deleted.

```
your agent  →  this package  →  ate-env-api  →  Substrate  →  one sandbox per chat
```

## Get started

Work through these in order. Skip any you already have.

| Step | What you need | Don't have it? |
| :---: | --- | --- |
| **1** | A running Kubernetes cluster, version 1.36 or later | [Get a cluster](#step-1-kubernetes) |
| **2** | Agent Substrate, with a worker pool | [Install Substrate](#step-2-agent-substrate) |
| **3** | ate-env-api, the server this package talks to | [Set up ate-env-api](#step-3-ate-env-api) |
| **4** | A template that says what a sandbox looks like | [Create a template](#step-4-sandbox-template) |
| **5** | This package in your [eve](https://eve.dev) agent | [Connect your agent](#step-5-your-agent) |

Steps 1 to 4 are done once per cluster. After that, a new agent only needs step 5 and [permission to connect](#security).

---

### Step 1: Kubernetes

You need Kubernetes **1.36 or later**. On 1.36 you also have to turn on some features, which are listed in [Substrate's cluster requirements](https://github.com/agent-substrate/substrate/blob/main/docs/guides/operator-install.md#cluster-requirements). They're on by default from 1.37.

**Don't have a cluster?** To try it on your computer, Substrate's [quickstart](https://github.com/agent-substrate/substrate#quickstart-development) creates a local one and installs Substrate on it.

**Check it:**

```sh
kubectl version
```

### Step 2: Agent Substrate

**Don't have Substrate?** Pick the guide that fits:

- [Quickstart](https://github.com/agent-substrate/substrate#quickstart-development), for a local cluster
- [Helm chart](https://github.com/agent-substrate/substrate/tree/main/charts/substrate#install), for any cluster
- [Google Kubernetes Engine](https://docs.cloud.google.com/kubernetes-engine/ai-ml/install-overview-substrate)

You also need the `kubectl ate` command. Download `kubectl-ate` from [Substrate's releases](https://github.com/agent-substrate/substrate/releases) and put it on your `PATH`.

**Don't have a worker pool?** Workers are the pods that awake sandboxes run in. Clone this repo, set the version in [`examples/worker-pool.yaml`](examples/worker-pool.yaml) to match your Substrate, and apply it:

```sh
git clone https://github.com/chukaofili/eve-sandbox-substrate.git
cd eve-sandbox-substrate
kubectl apply -f examples/worker-pool.yaml
```

**Check it.** You should see at least one active worker:

```sh
kubectl ate get workers
```

### Step 3: ate-env-api

[ate-env-api](https://github.com/agent-substrate/env) creates sandboxes and passes commands to them. It's part of the Agent Substrate project. You run one per cluster, and all the agents you trust can share it.

Run these commands from a clone of this repo.

**1. Choose your registry.** This is where your images will live. Set it to your registry's address plus your username or organization:

```sh
export REGISTRY=docker.io/my-org
```

| Registry | `REGISTRY` |
| --- | --- |
| Docker Hub | `docker.io/my-org` |
| GitHub | `ghcr.io/my-org` |
| Google Cloud | `us-docker.pkg.dev/my-project/my-repo` |
| AWS | `123456789012.dkr.ecr.us-east-1.amazonaws.com` |
| Your own | `registry.example.com` |

Log in to it with `docker login`, then put it in the example files:

```sh
sed -i.bak "s|registry.example.com|$REGISTRY|" examples/*.yaml && rm examples/*.bak
```

**2. Build the images** and push them:

```sh
docker build --platform linux/amd64 --target ate-env-api -t $REGISTRY/ate-env-api:1.0.0 --push docker
docker build --platform linux/amd64 --target eve-sandbox-base -t $REGISTRY/eve-sandbox-base:1.0.0 --push docker
```

The first is the server. The second is the sandbox image, which you use in step 4. If your nodes are ARM, use `linux/arm64`. On AWS, create the two repositories first.

**3. Let it through Substrate's router.** Add this to your Substrate Helm values, and keep what's already in the list:

```yaml
atenetRouter:
  ingressAllowedSPIFFEIDs:
    - spiffe://cluster.local/ns/ate-env/sa/ate-env-api
```

**4. Give it a place to keep sandboxes**, called an atespace, and access to it. Do this before you start the server, or it will crash:

```sh
kubectl ate create atespace ate-env
kubectl ate create access-policy -a ate-env -f examples/access-policy.yaml
```

**5. Start it.** In [`examples/ate-env-api.yaml`](examples/ate-env-api.yaml), replace `my-agent` with your agent's namespace and pod label. Then run:

```sh
kubectl apply -f examples/ate-env-api.yaml
```

**Check it:**

```sh
kubectl -n ate-env rollout status deployment/ate-env-api
```

### Step 4: Sandbox template

A template sets the image, CPU and memory each sandbox gets.

**1. Get your sandbox image's digest.** Substrate needs a digest, not a tag:

```sh
DIGEST=$(docker buildx imagetools inspect $REGISTRY/eve-sandbox-base:1.0.0 --format '{{.Manifest.Digest}}')
echo $DIGEST
```

**2. Create the template.** This puts the digest in [`examples/template.yaml`](examples/template.yaml) and creates it:

```sh
sed -i.bak "s|sha256:<digest>|$DIGEST|" examples/template.yaml && rm examples/template.yaml.bak
kubectl ate create actor-template -f examples/template.yaml
```

**Check it.** `eve-base` should be listed, with nothing under `ERROR`:

```sh
kubectl ate get actor-templates -a ate-env
```

A template can't be changed later. For a new image, create a template with a new name.

### Step 5: Your agent

**1. Install the package** in your eve project:

```sh
npm install @chukaofili/eve-sandbox-substrate
```

**2. Use it** in `agent/sandbox.ts`:

```ts
import { SubstrateSandbox } from "@chukaofili/eve-sandbox-substrate";
import { defineSandbox } from "eve/sandbox";

export const environment = SubstrateSandbox.environment({
  // The name of the sandbox template you created in step 4.
  template: "eve-base",
  // The URL of the ate-env-api service you installed in step 3.
  // Format: http://<service>.<namespace>.svc.cluster.local:<port>
  url: "http://ate-env-api.ate-env.svc.cluster.local:7777",
});

export default defineSandbox(() => environment.open());
```

**Check it.** Ask your agent to run a command, then look for its sandbox:

```sh
kubectl ate get actors -a ate-env
```

**Running your agent on your computer?** Forward the port, and set `url` to `http://127.0.0.1:7777`:

```sh
kubectl -n ate-env port-forward svc/ate-env-api 7777
```

---

## Options

| Option | What it does | Default |
| --- | --- | --- |
| `template` | The template new sandboxes start from | Required |
| `url` | The address of ate-env-api | `SUBSTRATE_ENV_URL` |
| `atespace` | The atespace that holds the template and the sandboxes | `ate-env` |
| `idleTimeoutMs` | How long a quiet chat keeps its sandbox awake, in milliseconds. `false` never suspends it. | `300000` (5 minutes) |

eve's `prepare` option isn't supported. Put your tools in the sandbox image instead.

## Use your own sandbox image

The base image has bash, curl, git, jq, Node.js, Python and ripgrep.

In these Dockerfiles, replace `registry.example.com` with your `REGISTRY`.

**To add tools,** build on top of it:

```dockerfile
FROM registry.example.com/eve-sandbox-base:1.0.0
RUN apt-get update && apt-get install -y ffmpeg
```

**To start from another image,** it needs `bash` and the small program that runs commands for ate-env. Build and push that program first:

```sh
docker build --platform linux/amd64 --target ate-env-guest -t $REGISTRY/ate-env-guest:1.0.0 --push docker
```

Then copy it in. Keep everything after the `FROM` line:

```dockerfile
FROM python:3.14-slim
COPY --from=registry.example.com/ate-env-guest:1.0.0 /ate-env-guest /usr/local/bin/ate-env-guest
RUN mkdir -p /workspace
ENV HOME=/root
WORKDIR /workspace
CMD ["ate-env-guest", "-workspace", "/"]
```

Push your image, [create a template](#step-4-sandbox-template) for it, and use that template's name in `template`.

## Security

> [!WARNING]
> ate-env-api doesn't check who is calling. Anyone who can reach it and knows a sandbox's id can read, change or delete that sandbox. Never expose it outside your cluster.

**Choose who can connect.** The NetworkPolicy at the end of [`examples/ate-env-api.yaml`](examples/ate-env-api.yaml) lists the agents allowed in. To add another, add an entry under `from`:

```yaml
- namespaceSelector:
    matchLabels:
      kubernetes.io/metadata.name: another-agent
  podSelector:
    matchLabels:
      app: another-agent
```

This only works if your cluster's network plugin enforces NetworkPolicies. Only let in agents you trust with each other's sandboxes.

**Sandboxes have no internet access** until you give them a [Substrate egress policy](https://github.com/agent-substrate/substrate/blob/main/docs/guides/egress-traffic.md).

## Troubleshooting

| Problem | Likely cause |
| --- | --- |
| ate-env-api keeps crashing with `PermissionDenied` | The atespace or access policy is missing. See [step 3](#step-3-ate-env-api). |
| ate-env-api can't pull its image | Your registry is private. Add `imagePullSecrets` to the Deployment. |
| The template shows an image error | Substrate pulls sandbox images itself, so a private registry's login goes in your Substrate setup. |
| Your agent can't connect to ate-env-api | The agent isn't in the [NetworkPolicy](#security), or its own policy blocks port 7777. |
| Sandboxes are created, but commands fail | ate-env-api isn't in the [router's allowed list](#step-3-ate-env-api). |
| New sandboxes don't start when many chats are active | The workers are full. Raise `replicas` in your worker pool. |
| `npm install` or `git clone` fails in a sandbox | Sandboxes have [no internet access](#security) by default. |

ate-env is alpha, and the images are built from one fixed commit of it. If it doesn't match your Substrate version, build them with `--build-arg ATE_ENV_COMMIT=<commit>`.

## Contributing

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

To release, set the version with `npm version <version> --no-git-tag-version`, merge it, then push a matching tag, such as `v1.0.0`. That publishes to npm and creates the GitHub release.

## License

[Apache-2.0](LICENSE). `proto/` and `src/gen/` come from [ate-env](https://github.com/agent-substrate/env), copyright Google LLC and the Agent Substrate Authors.
