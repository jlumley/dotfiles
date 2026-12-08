#!/bin/sh
# Builds bin/herdr-now-playing from Sources/. Needs swiftc from the Xcode Command Line Tools.
set -eu
cd "$(dirname "$0")"
mkdir -p bin
xcrun swiftc -O -o bin/herdr-now-playing Sources/*.swift
