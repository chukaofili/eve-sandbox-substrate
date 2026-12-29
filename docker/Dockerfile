# ate-env's released images are for older Substrate versions, so build from source.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS build
RUN apk add --no-cache git
ARG ATE_ENV_COMMIT=4014d5816f9cfb389256fd8cc25ae020d40162e2
ARG TARGETOS TARGETARCH
RUN git init -q /src && cd /src \
  && git fetch -q --depth 1 https://github.com/agent-substrate/env "$ATE_ENV_COMMIT" \
  && git checkout -q FETCH_HEAD \
  && mkdir /out \
  && CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /out/ ./cmd/ate-env-guest ./cmd/ate-env-api

# The API that creates sandboxes and passes commands to them.
FROM gcr.io/distroless/static-debian12:nonroot AS ate-env-api
COPY --from=build /out/ate-env-api /ate-env-api
EXPOSE 7777
ENTRYPOINT ["/ate-env-api"]

# Only the program that runs inside a sandbox, to copy into your own image.
FROM scratch AS ate-env-guest
COPY --from=build /out/ate-env-guest /ate-env-guest

# A ready-made sandbox.
FROM debian:13-slim AS eve-sandbox-base
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl git jq nodejs npm python3 ripgrep \
  && rm -rf /var/lib/apt/lists/* && mkdir -p /workspace
COPY --from=build /out/ate-env-guest /usr/local/bin/ate-env-guest
ENV HOME=/root
WORKDIR /workspace
CMD ["ate-env-guest", "-workspace", "/"]
