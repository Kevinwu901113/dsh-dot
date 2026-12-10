#!/usr/bin/env bash
# Build the phone agent (docs/PHONE-AGENT.md) into vendor/dsh-dot-phone.jar, the jar the plugin ships and pushes to
# her phone. Needs a JDK and, from an Android SDK, platforms/android-35/android.jar and a build-tools with d8:
#   ANDROID_HOME=… [BT=<build-tools dir>] scripts/build-phone-agent.sh
# Commit the jar and vendor/dsh-dot-phone.json with the sources: a test fails when they are older than the sources.
set -euo pipefail
cd "$(dirname "$0")/.."

SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
PLAT="${PLAT:-$SDK/platforms/android-35/android.jar}"
BT="${BT:-$(ls -d "$SDK"/build-tools/* 2>/dev/null | sort -V | tail -1)}"
[[ -f "$PLAT" ]] || { echo "error: no android.jar at $PLAT" >&2; exit 1; }
[[ -x "$BT/d8" ]] || { echo "error: no d8 in build-tools at '$BT'" >&2; exit 1; }

SRC=android/phone-agent/src
PKG=dev/dshdot/phone
NAME=$(node -p "require('./package.json').version")
# The fingerprint of the sources, the same way test/phone-agent.test.js computes it: each file's path and content.
SOURCE=$(node scripts/phone-agent-source.mjs)

cat > "$SRC/$PKG/Version.java" <<JAVA
package dev.dshdot.phone;

/** Written by scripts/build-phone-agent.sh: which build this is. */
final class Version {
    static final String NAME = "$NAME";
    static final String SOURCE = "$SOURCE";
    private Version() {}
}
JAVA

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/classes" "$OUT/dex"
find "$SRC" -name '*.java' | sort > "$OUT/sources.txt"
javac -source 1.8 -target 1.8 -Xlint:-options -encoding UTF-8 -bootclasspath "$PLAT" -d "$OUT/classes" @"$OUT/sources.txt"
find "$OUT/classes" -name '*.class' | sort > "$OUT/classes.txt"
xargs "$BT/d8" --release --output "$OUT/dex" --lib "$PLAT" --min-api 30 < "$OUT/classes.txt"
mkdir -p vendor
( cd "$OUT/dex" && touch -t 202001010000 classes.dex && rm -f ../agent.jar && jar cfM ../agent.jar classes.dex )
cp "$OUT/agent.jar" vendor/dsh-dot-phone.jar
SHA=$(node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync('vendor/dsh-dot-phone.jar')).digest('hex'))")
printf '{\n  "version": "%s",\n  "source": "%s",\n  "sha256": "%s"\n}\n' "$NAME" "$SOURCE" "$SHA" > vendor/dsh-dot-phone.json
ls -l vendor/dsh-dot-phone.jar
cat vendor/dsh-dot-phone.json
