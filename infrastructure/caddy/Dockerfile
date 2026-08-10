FROM golang:1.26.5-alpine3.23@sha256:622e56dbc11a8cfe87cafa2331e9a201877271cbff918af53d3be315f3da88cc AS builder

ARG CADDY_COMMIT=e2eee6a7fce366321294c9c2a79f3146891dcbdf
ARG CADDY_VERSION=v2.11.4
ARG GRPC_VERSION=v1.82.1
ARG X_TEXT_VERSION=v0.39.0

RUN apk add --no-cache git \
    && git init /src \
    && git -C /src remote add origin https://github.com/caddyserver/caddy.git \
    && git -C /src fetch --depth 1 origin "${CADDY_COMMIT}" \
    && git -C /src checkout --detach FETCH_HEAD \
    && test "$(git -C /src rev-parse HEAD)" = "${CADDY_COMMIT}"

WORKDIR /src

# Caddy 2.11.4 predates these upstream dependency patches. Keep Caddy's exact
# release source and apply fixed direct constraints; Go's minimum-version
# selection also advances the transitively required module graph, whose sums
# are verified before building with the pinned toolchain.
RUN go get "google.golang.org/grpc@${GRPC_VERSION}" "golang.org/x/text@${X_TEXT_VERSION}" \
    && go mod tidy \
    && go mod verify \
    && CGO_ENABLED=0 go build \
        -buildvcs=false \
        -trimpath \
        -ldflags "-s -w -X github.com/caddyserver/caddy/v2.CustomVersion=${CADDY_VERSION}-poli.1" \
        -o /out/caddy \
        ./cmd/caddy

FROM alpine:3.23@sha256:fd791d74b68913cbb027c6546007b3f0d3bc45125f797758156952bc2d6daf40

ENV XDG_CONFIG_HOME=/tmp/caddy/config \
    XDG_DATA_HOME=/tmp/caddy/data

RUN apk upgrade --no-cache \
    && apk add --no-cache ca-certificates \
    && install -d -m 0770 -o 65532 -g 101 /run/poli-track

COPY --from=builder /out/caddy /usr/local/bin/caddy-unprivileged

USER 65532:101
ENTRYPOINT ["/usr/local/bin/caddy-unprivileged"]
CMD ["run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
