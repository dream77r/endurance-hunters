#!/bin/sh
# Stage only the extension and its production dependencies, never the packaging tool.
set -eu
cd "$(dirname "$0")"
mkdir -p dist
stage=$(mktemp -d "$PWD/dist/package.XXXXXXXX")
cp ../../LICENSE README.md SAXES-LICENSE.txt extension.cjs preview.cjs package*.json .vscodeignore "$stage"
mkdir "$stage/node_modules"
cp -R node_modules/saxes node_modules/xmlchars "$stage/node_modules/"
out=${1:-"$PWD/dist/endurance-hunters-workouts.vsix"}
tool="$PWD/dist/packager/node_modules/.bin/vsce"
cd "$stage"
"$tool" package --out "$out"
