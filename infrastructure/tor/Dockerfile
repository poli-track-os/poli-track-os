FROM alpine:3.23@sha256:fd791d74b68913cbb027c6546007b3f0d3bc45125f797758156952bc2d6daf40

ARG TOR_VERSION=0.4.9.11-r0
ARG TORSOCKS_VERSION=2.5.0-r0

RUN apk upgrade --no-cache \
    && apk add --no-cache \
        "tor=${TOR_VERSION}" \
        "torsocks=${TORSOCKS_VERSION}" \
    && install -d -m 0700 -o tor -g tor \
        /var/lib/tor/data \
        /var/lib/tor/onion-service

COPY --chmod=0555 tor-bootstrap-health /usr/local/bin/tor-bootstrap-health
COPY --chmod=0555 tor-onion-bootstrap-health /usr/local/bin/tor-onion-bootstrap-health
COPY --chmod=0555 tor-onion-probe-health /usr/local/bin/tor-onion-probe-health

USER tor

ENTRYPOINT ["tor"]
CMD ["-f", "/etc/tor/torrc"]
