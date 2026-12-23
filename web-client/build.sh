#!/bin/sh
# Builds iroh for the link page into site/__link/iroh. Needs Rust's wasm32-unknown-unknown target and wasm-pack; on macOS
# also zig (Homebrew's), as Apple's ar makes no archive of WebAssembly objects.
set -e
cd "$(dirname "$0")"
if [ "$(uname)" = Darwin ] && [ -z "$AR_wasm32_unknown_unknown" ]; then
	mkdir -p target
	printf '#!/bin/sh\nexec zig ar "$@"\n' > target/zig-ar
	chmod +x target/zig-ar
	export AR_wasm32_unknown_unknown="$PWD/target/zig-ar"
fi
# Error messages name source files: without this, by this machine's own folders.
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="--cfg getrandom_backend=\"wasm_js\" --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo --remap-path-prefix=$PWD=/web-client --remap-path-prefix=$(rustc --print sysroot)=/rust"
exec wasm-pack build --release --target web --out-dir site/__link/iroh --out-name iroh --no-pack
