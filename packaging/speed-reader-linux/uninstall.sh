#!/usr/bin/env bash
set -euo pipefail

PREFIX="${HOME}/.local"
PURGE_DATA=0

for arg in "$@"; do
  case "$arg" in
    --prefix=*) PREFIX="${arg#*=}" ;;
    --system) PREFIX="/usr/local" ;;
    --purge-data) PURGE_DATA=1 ;;
    -h|--help)
      echo "Usage: ./uninstall.sh [--prefix=<dir>] [--system] [--purge-data]"
      exit 0
      ;;
  esac
done

BIN_PATH="${PREFIX}/bin/anagnosis"
SHARE_DIR="${PREFIX}/share/anagnosis"
DESKTOP_FILE="${PREFIX}/share/applications/anagnosis.desktop"
AUTOSTART_FILE="${XDG_CONFIG_HOME:-${HOME}/.config}/autostart/anagnosis.desktop"

if [ -x "${BIN_PATH}" ]; then
  "${BIN_PATH}" --quit >/dev/null 2>&1 || true
fi

rm -f "${BIN_PATH}" "${DESKTOP_FILE}" "${AUTOSTART_FILE}"
for sz in 16 32 48 128 256; do
  rm -f "${PREFIX}/share/icons/hicolor/${sz}x${sz}/apps/anagnosis.png"
done
rm -rf "${SHARE_DIR}"

if [ "${PURGE_DATA}" -eq 1 ] && [ -n "${HOME:-}" ]; then
  rm -rf "${XDG_DATA_HOME:-${HOME}/.local/share}/anagnosis"
  rm -rf "${XDG_CONFIG_HOME:-${HOME}/.config}/anagnosis"
fi

echo "Anagnosis uninstalled from ${PREFIX}."
