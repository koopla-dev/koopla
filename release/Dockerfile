# The hub image (ADR-0029 §5). release/dist.sh builds it from the binaries
# GoReleaser already built, so nothing compiles here and the image's binary
# is byte for byte the archive's. The build context is dist/.stage/image.

# distroless static: CA certificates and tzdata, no shell. Pinned by digest.
FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5

ARG TARGETARCH
ARG VERSION
ARG REVISION

LABEL org.opencontainers.image.source="https://github.com/koopla-dev/koopla" \
      org.opencontainers.image.title="koopla-hub" \
      org.opencontainers.image.description="The Koopla hub: apps use each other's actions and events through explicit rules, with no AI at runtime." \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"

COPY LICENSE /LICENSE
COPY licenses/ /licenses/
COPY linux/${TARGETARCH}/koopla-hub /koopla-hub
# An empty folder owned by nonroot, so a new named volume on /data is writable.
COPY --chown=65532:65532 data/ /data/

USER 65532:65532
# The hub's name when --name doesn't set one. Without it, the hub would take
# the host name, which in a container is its ID.
ENV KOOPLA_HUB_NAME=koopla-hub
EXPOSE 7400
ENTRYPOINT ["/koopla-hub"]
# The only address a published port reaches. The host decides who can reach
# it: the docs write -p 127.0.0.1:7400:7400.
CMD ["--listen=0.0.0.0:7400", "--db=/data/koopla-hub.db"]
