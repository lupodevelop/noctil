#!/usr/bin/env bash
# Builds noctil-wasm (with SIMD, see .cargo/config.toml) and writes the
# JavaScript bindings into packages/three/wasm.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

profile="${1:-release}"
# Prefer rustup's toolchain (it honours rust-toolchain.toml and has the wasm
# target) over another cargo found first on PATH.
if command -v rustup >/dev/null; then
  PATH="$(dirname "$(rustup which cargo)"):$PATH"
fi
crate_version="$(cargo metadata --format-version 1 --locked \
  | node -e 'const m = JSON.parse(require("fs").readFileSync(0)); console.log(m.packages.find(p => p.name === "wasm-bindgen").version)')"
cli_version="$(wasm-bindgen --version 2>/dev/null | awk '{print $2}' || true)"
if [ "$cli_version" != "$crate_version" ]; then
  echo "wasm-bindgen CLI ${cli_version:-missing}, crate $crate_version." >&2
  echo "Install the matching CLI: cargo install --locked wasm-bindgen-cli --version $crate_version" >&2
  exit 1
fi

flags=()
bindgen_flags=()
# Release builds drop the name section, which only names functions in stack traces.
[ "$profile" = release ] && flags=(--release) && bindgen_flags=(--remove-name-section)
cargo build -p noctil-wasm --target wasm32-unknown-unknown --locked "${flags[@]}"
wasm-bindgen --target web --out-dir packages/three/wasm "${bindgen_flags[@]}" \
  "target/wasm32-unknown-unknown/$profile/noctil_wasm.wasm"
