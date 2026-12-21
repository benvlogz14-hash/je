#!/bin/sh
# Starts Campaign HQ as the user "hq".
# A new disk from a hosting provider is often owned by root, so when the container starts as root this gives the data
# folder to "hq" first. The server itself never runs as root.
set -eu

DATA="${HQ_DATA:-/data}"

if [ "$(id -u)" = "0" ]; then
    mkdir -p "$DATA"
    # Only change owners when needed, so a large data folder does not slow every start.
    if [ "$(stat -c %u "$DATA")" != "10001" ]; then
        chown -R hq:hq "$DATA"
    fi
    exec setpriv --reuid=hq --regid=hq --init-groups "$@"
fi

exec "$@"
