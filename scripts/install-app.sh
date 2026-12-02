#!/bin/sh
# Install the Chief desktop app on an Apple silicon Mac.
#
#   curl -fsSL https://raw.githubusercontent.com/ccwukong/chief/main/scripts/install-app.sh | sh
#
# Why this exists: macOS marks a file as "downloaded from the internet" only when the *downloading
# application* asks it to — browsers and messengers do, `curl` does not. So an app fetched this way
# carries no `com.apple.quarantine` flag, and Gatekeeper has nothing to stop at first launch. That is
# the whole point: it is the one install path that needs no Terminal command afterwards and no
# "Open Anyway" trip through System Settings. It is also the reason this script never clears the flag
# itself — clearing another app's flag is what malware installers do, and it is not needed here.
#
# The app is still ad-hoc signed and not notarized (backlog B.8). This script does not change that;
# it only avoids the warning that an unsigned app's quarantine flag produces.
#
# Options (as arguments, when run from a file rather than piped):
#   --version <x.y.z>   install that release instead of the newest
#   --dir <path>        install into this directory instead of /Applications
#   --dry-run           say what would happen, download nothing

set -eu

REPO="ccwukong/chief"
VERSION=""
DEST="/Applications"
DRY_RUN=0

die() { printf 'chief: %s\n' "$1" >&2; exit 1; }
say() { printf '%s\n' "$1"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="${2:?--version needs a version, like 0.2.8}"; shift 2 ;;
    --dir) DEST="${2:?--dir needs a path}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

# ── the Mac this is for ──────────────────────────────────────────────────────────────────────────
[ "$(uname -s)" = "Darwin" ] || die "this installs the macOS app; on another system build from source (npm run build) or use the CLI"
ARCH="$(uname -m)"
[ "$ARCH" = "arm64" ] || die "the published build is for Apple silicon (arm64); this Mac is $ARCH. Build from source instead: npm run build:desktop"

command -v curl >/dev/null 2>&1 || die "curl is needed to download the app"
command -v hdiutil >/dev/null 2>&1 || die "hdiutil is needed to open the disk image"

# ── which release ───────────────────────────────────────────────────────────────────────────────
# Newest tag from the /releases/latest redirect, so no JSON parser is needed.
if [ -z "$VERSION" ]; then
  VERSION="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" 2>/dev/null | sed -n 's#.*/tag/v##p')"
  [ -n "$VERSION" ] || die "could not read the newest version from GitHub; pass --version x.y.z"
fi
case "$VERSION" in v*) VERSION="${VERSION#v}" ;; esac

ASSET="chief-$VERSION-apple-silicon.dmg"
BASE="https://github.com/$REPO/releases/download/v$VERSION"

say "Chief $VERSION, Apple silicon"
say "  from $BASE/$ASSET"
say "  to   $DEST/Chief.app"

if [ "$DRY_RUN" = "1" ]; then
  say "dry run: nothing downloaded, nothing installed"
  exit 0
fi

# ── download, and prove it is the file that was published ───────────────────────────────────────
WORK="$(mktemp -d "${TMPDIR:-/tmp}/chief-install.XXXXXX")"
mkdir -p "$WORK/mnt"
cleanup() {
  detach
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

say "downloading…"
curl -fsSL -o "$WORK/$ASSET" "$BASE/$ASSET" || die "download failed: $BASE/$ASSET"
# A missing digest is a failure, not a warning.
curl -fsSL -o "$WORK/$ASSET.sha256" "$BASE/$ASSET.sha256" || die "the release has no .sha256 for $ASSET; refusing to install unverified"
( cd "$WORK" && shasum -a 256 -c "$ASSET.sha256" ) || die "the download does not match its published sha256; nothing was installed"

# ── copy the app into place ─────────────────────────────────────────────────────────────────────
# `hdiutil attach -mountpoint` fails on macOS 26 ("Device not configured"); plain `hdiutil attach` is the fallback for older systems.
MOUNT=""
ATTACH_WITH=""
attach() {
  if diskutil image attach "$1" --mountOptions nobrowse --readOnly --mountPoint "$2" >/dev/null 2>&1; then
    MOUNT="$2"; ATTACH_WITH="diskutil"; return 0
  fi
  out="$(hdiutil attach "$1" -nobrowse -readonly 2>/dev/null)" || return 1
  found="$(printf '%s\n' "$out" | sed -n 's#.*\(/Volumes/.*\)#\1#p' | tail -1)"
  [ -n "$found" ] || return 1
  MOUNT="$found"; ATTACH_WITH="hdiutil"; return 0
}
detach() {
  [ -n "$MOUNT" ] || return 0
  if [ "$ATTACH_WITH" = "diskutil" ]; then diskutil eject "$MOUNT" >/dev/null 2>&1 || true
  else hdiutil detach "$MOUNT" >/dev/null 2>&1 || hdiutil detach "$MOUNT" -force >/dev/null 2>&1 || true; fi
}

attach "$WORK/$ASSET" "$MOUNT" || die "could not open the disk image"
# `Chief.app` from 0.5.0, `chief.app` before; use the spelling on the image.
APP=$(ls "$MOUNT" | grep -ix 'chief\.app' | head -n 1)
[ -n "$APP" ] && [ -d "$MOUNT/$APP" ] || die "the disk image has no Chief.app in it"

mkdir -p "$DEST" 2>/dev/null || true
# Fall back to ~/Applications rather than escalating with sudo.
if [ ! -w "$DEST" ]; then
  DEST="$HOME/Applications"
  mkdir -p "$DEST"
  say "  ($DEST is not writable; installing to $DEST instead)"
fi

# Check both spellings so a case-sensitive disk never keeps the pre-0.5.0 copy beside the new one.
if [ -e "$DEST/Chief.app" ] || [ -e "$DEST/chief.app" ]; then
  say "replacing the Chief in $DEST"
  # Copying over a running app leaves a mixed bundle; the process name is matched without case.
  if pgrep -ix chief >/dev/null 2>&1; then
    say "  quitting the running Chief first"
    osascript -e 'quit app id "dev.chief.app"' >/dev/null 2>&1 || true
    i=0
    while pgrep -ix chief >/dev/null 2>&1 && [ "$i" -lt 20 ]; do i=$((i + 1)); sleep 0.5; done
    pgrep -ix chief >/dev/null 2>&1 && die "Chief is still running; quit it (⌘Q) and run this again"
  fi
  rm -rf "$DEST/Chief.app" "$DEST/chief.app"
fi

ditto "$MOUNT/$APP" "$DEST/$APP" || die "could not copy $APP to $DEST"
detach

# Never clear the quarantine flag silently; print the command instead.
if xattr -p com.apple.quarantine "$DEST/$APP" >/dev/null 2>&1; then
  say ""
  say "installed, but it carries the quarantine flag; clear it with:"
  say "  xattr -dr com.apple.quarantine \"$DEST/$APP\""
else
  say ""
  say "installed: $DEST/$APP — open it from Applications, Finder or Spotlight"
fi
say "The same data as the CLI: ~/.chief. The log is ~/.chief/logs/chief.log (Help → Reveal Log in Finder)."
