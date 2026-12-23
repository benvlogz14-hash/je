# Campaign HQ as a container.
#
# Build it from the campaign-hq folder (the one with Cargo.toml in it):
#   docker build -f deploy/Dockerfile -t campaign-hq .
# Run it, keeping the data in a volume called campaign-hq-data:
#   docker run -d --name campaign-hq -p 4300:4300 -v campaign-hq-data:/data \
#     -e HQ_PUBLIC_URL=https://hq.example.org campaign-hq
#
# The server runs as the user "hq" (not root). The data folder /data holds the database, uploaded files and the
# secret key that locks the saved passwords for ActBlue, Meta, Google and Claude: keep it on a volume and back it up.

# ---- 1. Build the program ----------------------------------------------------------------------------------------
FROM rust:1-slim-trixie AS build
WORKDIR /src

# The web files are built into the program, so they are copied in with the Rust code.
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY web ./web
# The Meta review text is built in too (crates/channels/src/review.rs).
COPY docs/meta-app-review ./docs/meta-app-review

# The cache mounts keep downloaded packages and finished pieces between builds, so a second build is much faster.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p hq-server \
    && cp target/release/campaign-hq /campaign-hq

# ---- 2. The small image that runs it -----------------------------------------------------------------------------
FROM debian:trixie-slim

# A plain user to run the server, and the data folder it owns.
RUN useradd --system --uid 10001 --user-group --home-dir /data --no-create-home --shell /usr/sbin/nologin hq \
    && mkdir -p /data && chown hq:hq /data

COPY --from=build /campaign-hq /usr/local/bin/campaign-hq
COPY deploy/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/campaign-hq

ENV HQ_DATA=/data \
    HQ_PORT=4300 \
    HQ_BIND=0.0.0.0 \
    RUST_LOG=info,tower_http=info,hyper=warn

VOLUME ["/data"]
EXPOSE 4300

# The entrypoint only makes sure the data folder belongs to "hq" (hosting providers often hand over a new disk owned
# by root), then starts the server as "hq". Run the container with --user 10001 if you prefer it never starts as root.
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["campaign-hq"]
