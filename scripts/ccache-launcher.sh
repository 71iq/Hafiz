#!/usr/bin/env bash
# Wraps ccache so Android C++ builds across clean checkouts and git worktrees share one cache.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export CCACHE_BASEDIR="${CCACHE_BASEDIR:-$ROOT}"
export CCACHE_NOHASHDIR="${CCACHE_NOHASHDIR:-1}"
export CCACHE_SLOPPINESS="${CCACHE_SLOPPINESS:-pch_defines,time_macros,include_file_mtime,include_file_ctime}"
exec ccache "$@"
