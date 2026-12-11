#!/bin/sh
# Re-encodes the Bistro textures as KTX2, so they stay compressed on the GPU:
# UASTC for normal maps, ETC1S for the rest. Meshes stay Draco-compressed.
# Normal maps go down to 512 px: UASTC is large on disk, and this CLI does
# not pass its rate-distortion options on to the encoder.
#
#   sh compress-bistro.sh public/assets/bistro/bistro.glb public/assets/bistro/bistro.ktx2.glb
#
# Needs Node and KTX-Software (`ktx` on the PATH):
# https://github.com/KhronosGroup/KTX-Software/releases
set -eu
SRC="$1"
OUT="$2"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
run() { npx -y @gltf-transform/cli@4.5.1 "$@"; }
# The KTX encoder reads PNG and JPEG only.
run png "$SRC" "$WORK/png.glb" --formats webp
run resize "$WORK/png.glb" "$WORK/small.glb" --pattern '*_Normal*' --width 512 --height 512
run uastc "$WORK/small.glb" "$WORK/normals.glb" --slots normalTexture --level 2 --zstd 18
run etc1s "$WORK/normals.glb" "$WORK/all.glb" --slots '!normalTexture' --quality 192
run draco "$WORK/all.glb" "$OUT"
