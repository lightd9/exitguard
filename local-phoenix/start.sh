#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
export RISE_SDK_LOCALNET_ETERNAL_SO="${RISE_SDK_LOCALNET_ETERNAL_SO:-../programs/phoenix_eternal.so}"
export RISE_SDK_LOCALNET_EMBER_SO="${RISE_SDK_LOCALNET_EMBER_SO:-../programs/phoenix_ember_program.so}"
exec ./node_modules/.bin/tsx service.ts
