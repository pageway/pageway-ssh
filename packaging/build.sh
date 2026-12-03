#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$ROOT"
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || { printf '%s\n' 'Build on Linux x86_64.' >&2; exit 1; }
TOOLS="$ROOT/.tools"
mkdir -p "$TOOLS" "$ROOT/dist"
ZIG_VERSION=0.17.1
ZIG_DIR="$TOOLS/zig-x86_64-linux-$ZIG_VERSION"
if [[ ! -x "$ZIG_DIR/zig" ]]; then
    curl --fail --location --show-error "https://ziglang.org/download/$ZIG_VERSION/zig-x86_64-linux-$ZIG_VERSION.tar.xz" --output "$TOOLS/zig-linux.tar.xz"
    printf '%s  %s\n' '3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a' "$TOOLS/zig-linux.tar.xz" | sha256sum --check
    tar -xJf "$TOOLS/zig-linux.tar.xz" -C "$TOOLS"
    rm "$TOOLS/zig-linux.tar.xz"
fi
[[ $("$ZIG_DIR/zig" version) == "$ZIG_VERSION" ]]
WASM_BINDGEN_REV=c93b8ae848d4d9e6beaeaf9516e18a7cadd818a2
WASM_BINDGEN_ROOT="$TOOLS/wasm-bindgen-$WASM_BINDGEN_REV"
export PATH="$WASM_BINDGEN_ROOT/bin:$TOOLS/cargo/bin:$ZIG_DIR:$PATH"
cargo install cargo-zigbuild --version 0.24.1 --locked --root "$TOOLS/cargo"
if [[ ! -x "$WASM_BINDGEN_ROOT/bin/wasm-bindgen" ]]; then
    cargo install wasm-bindgen-cli --git https://github.com/pageway/wasm-bindgen --rev "$WASM_BINDGEN_REV" --locked --root "$WASM_BINDGEN_ROOT"
fi
[[ $(wasm-bindgen --version) == 'wasm-bindgen 0.2.130' ]]
cat > "$TOOLS/zig-cc.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
args=("$@")
for i in "${!args[@]}"; do
    if [[ ${args[$i]} == --target=wasm32-unknown-unknown ]]; then
        args[$i]=--target=wasm32-freestanding
    fi
done
exec "$(dirname -- "${BASH_SOURCE[0]}")/zig-x86_64-linux-0.17.1/zig" cc "${args[@]}"
EOF
cat > "$TOOLS/zig-ar.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
exec "$(dirname -- "${BASH_SOURCE[0]}")/zig-x86_64-linux-0.17.1/zig" ar "$@"
EOF
chmod 755 "$TOOLS/zig-cc.sh" "$TOOLS/zig-ar.sh"
cargo fetch --manifest-path crates/browser-ssh/Cargo.toml --locked
cargo fetch --manifest-path gateway/Cargo.toml --locked
CC_wasm32_unknown_unknown="$TOOLS/zig-cc.sh" AR_wasm32_unknown_unknown="$TOOLS/zig-ar.sh" RUSTFLAGS='--cfg getrandom_backend="wasm_js"' \
    cargo build --manifest-path crates/browser-ssh/Cargo.toml --target wasm32-unknown-unknown --locked --release
mkdir -p crates/browser-ssh/pkg
wasm-bindgen crates/browser-ssh/target/wasm32-unknown-unknown/release/pageway_ssh_web.wasm --target web --out-dir crates/browser-ssh/pkg
(cd frontend && npm ci --include=optional && npm test && npm run build)
RUSTFLAGS='' cargo zigbuild --manifest-path gateway/Cargo.toml --target x86_64-unknown-linux-musl --locked --release
VERSION=$(tr -d '\r\n' < VERSION)
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
DELIVERY="pageway-ssh_${VERSION}_amd64"
python3 packaging/build_deb.py --frontend-dist "$ROOT/frontend/dist" --version "$VERSION" \
    --maintainer "${PACKAGE_MAINTAINER:-Pageway SSH CI <noreply@github.com>}" \
    --libc-license "$ZIG_DIR/lib/libc/musl/COPYRIGHT" --output "$ROOT/dist/$DELIVERY.deb"
mkdir "$ROOT/dist/$DELIVERY"
cp "$ROOT/dist/$DELIVERY.deb" packaging/install_deb.py packaging/prepare_ssh.py packaging/detect_ssh.py "$ROOT/dist/$DELIVERY/"
(cd "$ROOT/dist/$DELIVERY" && sha256sum ./*.deb install_deb.py prepare_ssh.py detect_ssh.py > SHA256SUMS && sha256sum --check SHA256SUMS)
tar --owner=0 --group=0 --numeric-owner --mode='u=rwX,go=rX' -czf "$ROOT/dist/$DELIVERY.tar.gz" -C "$ROOT/dist" "$DELIVERY"
(cd dist && sha256sum "$DELIVERY.tar.gz" > SHA256SUMS)
