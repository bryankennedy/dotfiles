#!/bin/sh
# The pinned toolchain this repo's Forgejo Actions jobs need, installed into a
# node:22-trixie job container (root, Debian 13). See docs/claude-review.md.
#
#   sh .forgejo/ci/install-tools.sh test     bun (bun test tests/)
#   sh .forgejo/ci/install-tools.sh review   bun, Claude Code (the PR reviewer)
#
# Shell rather than Node because this is the script that puts bun on the box.
#
# Every downloaded binary is checked against a LITERAL digest: a checksum
# fetched from the same release as the artefact is not an independent check.
# To bump one, download the artefact on your own machine, hash it, compare that
# with the release's published sums, and paste the digest here with the
# version. tests/invariants/forgejo-ci.test.js refuses a digest that is not 64
# lowercase hex, and any download that skips fetch().
#
# Claude Code comes from npm pinned by version, not by hash: hash-pinning would
# mean pinning every transitive dependency too.
set -eu

BUN_ARM64_SHA256=baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e

DOWNLOAD_CACHE_DIR=/root/.cache/ci-downloads

CLAUDE_TGZ_SHA256=e960c4437f6f99648437784db43e04ad5f12711aecd710864f96876f94c2fc1a
CLAUDE_BIN_SHA256=4d704a8aecbe038affa3000f498ae17c1b4f753add8facb8764120affc99b658
CLAUDE_CACHE_DIR=/usr/local/lib/claude-code

BUN_VERSION=1.4.4
BUN_SHA256=bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c
CLAUDE_CODE_VERSION=2.1.309

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# fetch <url> <sha256> <dest> — the only way this script downloads anything.
fetch() {
  # Not `cached`: POSIX sh has no locals, and install_claude() keeps its own
  # path in `cached` across its fetch() call (INFRA-192 overwrote it).
  fetched="$DOWNLOAD_CACHE_DIR/$2"
  if [ -f "$fetched" ]; then
    cp "$fetched" "$3"
    if echo "$2  $3" | sha256sum -c --quiet - >/dev/null 2>&1; then
      echo "$(basename "$1"): restored from the runner cache, digest verified"
      return 0
    fi
    echo "cached $(basename "$1") failed its digest check: discarding it and downloading fresh" >&2
    rm -f "$fetched"
  fi
  # The forge's mirror first, where the runner sets CI_DOWNLOAD_MIRROR (the
  # review runner, INFRA-374). It is on the review bridge, so the fence lets
  # it through, and it names each file by its digest. The same digest check
  # decides, so the mirror is not trusted, only near.
  #
  # Each curl gives a connection 15 seconds (INFRA-388). Without that limit,
  # a host that the review fence drops held one try for about 135 seconds,
  # the kernel's SYN retries, and a blocked download held the review runner
  # for about 9 minutes before the review failed.
  if [ -n "${CI_DOWNLOAD_MIRROR:-}" ] && curl -fsS --connect-timeout 15 --max-time 120 -o "$3" "$CI_DOWNLOAD_MIRROR/$2" \
      && echo "$2  $3" | sha256sum -c --quiet - >/dev/null 2>&1; then
    echo "$(basename "$1"): fetched from the forge's mirror, digest verified"
  else
    if [ -n "${CI_DOWNLOAD_MIRROR:-}" ]; then
      echo "$(basename "$1"): not on the forge's mirror; downloading it from the origin" >&2
    fi
    curl -fsSL --connect-timeout 15 --retry 3 -o "$3" "$1"
    echo "$2  $3" | sha256sum -c --quiet -
  fi
  mkdir -p "$DOWNLOAD_CACHE_DIR"
  cp "$3" "$fetched"
}

apt_install() {
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$@" >/dev/null
}

install_bun() {
  # The job's architecture selects the release file and its digest
  # (INFRA-534): one runner is x86_64, and one is aarch64.
  # No host name here: the kit sync copies this function into public
  # repositories.
  case "$(uname -m)" in
    x86_64)
      bun_dir=bun-linux-x64
      fetch "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-x64.zip" \
        "$BUN_SHA256" "$tmp/bun.zip"
      ;;
    aarch64)
      bun_dir=bun-linux-aarch64
      fetch "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-aarch64.zip" \
        "$BUN_ARM64_SHA256" "$tmp/bun.zip"
      ;;
    *)
      echo "install_bun: no pinned bun for $(uname -m)" >&2
      exit 1
      ;;
  esac
  # node:22-trixie ships unzip, so this costs nothing today; it keeps a
  # slimmer image from failing every job that installs bun (argus, #107).
  command -v unzip >/dev/null || apt_install unzip
  unzip -q -o "$tmp/bun.zip" -d "$tmp"
  install -m 0755 "$tmp/$bun_dir/bun" /usr/local/bin/bun
  bun --version
}

# npm, not bun: the package's postinstall picks the platform's native binary,
# and bun does not run lifecycle scripts for dependencies it has not been told
# to trust.
install_claude() {
  # The review runs on the x64 runner only (`runs-on: review`), so only the x64 file has
  # a pin. Stop here on another architecture: the x64 file cannot run there.
  if [ "$(uname -m)" != x86_64 ]; then
    echo "install_claude: the pinned Claude Code is for x86_64, and this job runs on $(uname -m)" >&2
    exit 1
  fi
  cached="$CLAUDE_CACHE_DIR/claude"
  if [ -f "$cached" ] && echo "$CLAUDE_BIN_SHA256  $cached" | sha256sum -c --quiet - 2>/dev/null; then
    echo "claude ${CLAUDE_CODE_VERSION}: restored from the runner cache, digest verified"
  else
    if [ -e "$CLAUDE_CACHE_DIR" ]; then
      echo "restored claude binary failed its digest check: discarding it and downloading fresh" >&2
      rm -rf "$CLAUDE_CACHE_DIR"
    fi
    fetch "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-${CLAUDE_CODE_VERSION}.tgz" \
      "$CLAUDE_TGZ_SHA256" "$tmp/claude.tgz"
    tar -xzf "$tmp/claude.tgz" -C "$tmp" package/claude
    echo "$CLAUDE_BIN_SHA256  $tmp/package/claude" | sha256sum -c --quiet -
    install -D -m 0755 "$tmp/package/claude" "$cached"
  fi
  install -m 0755 "$cached" /usr/local/bin/claude
  claude --version
}

case "${1:-}" in
  test)
    # No apt up front: install_bun() runs it only if the image lacks unzip.
    install_bun
    ;;
  review)
    # No apt up front: node:22-trixie already has unzip, and the update alone
    # was ~11 s of every review. install_bun() falls back to apt if it is not.
    install_bun
    install_claude
    ;;
  *)
    echo "usage: $0 test|review" >&2
    exit 2
    ;;
esac
