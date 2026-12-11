#!/usr/bin/env bash
set -euo pipefail

# Anagnosis Linux Installer (per-user by default under ~/.local, no sudo required)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PREFIX="${HOME}/.local"
INSTALL_DESKTOP=1
INSTALL_AUTOSTART=1
INSTALL_EXTENSION="ask"
SETUP_GNOME_KEY="ask"
NON_INTERACTIVE=0

for arg in "$@"; do
  case "$arg" in
    --prefix=*) PREFIX="${arg#*=}" ;;
    --system) PREFIX="/usr/local" ;;
    --no-desktop) INSTALL_DESKTOP=0 ;;
    --no-autostart) INSTALL_AUTOSTART=0 ;;
    --install-extension) INSTALL_EXTENSION="yes" ;;
    --no-extension) INSTALL_EXTENSION="no" ;;
    --setup-hotkey) SETUP_GNOME_KEY="yes" ;;
    --no-hotkey) SETUP_GNOME_KEY="no" ;;
    --yes|--silent|-y) NON_INTERACTIVE=1 ;;
    -h|--help)
      cat <<'EOF'
Anagnosis Linux Installer

Usage: ./install.sh [options]
  --prefix=<dir>       Install prefix (default: ~/.local)
  --system             Install system-wide to /usr/local (requires root)
  --no-desktop         Skip .desktop launcher & icon installation
  --no-autostart       Skip login autostart entry (~/.config/autostart)
  --install-extension  Copy Chrome/Edge extension path & open extensions page
  --no-extension       Skip browser extension onboarding step
  --setup-hotkey       Bind Alt+Shift+R -> anagnosis --selection in GNOME
  --no-hotkey          Skip GNOME hotkey registration
  --silent, --yes      Non-interactive install
EOF
      exit 0
      ;;
  esac
done

BIN_DIR="${PREFIX}/bin"
SHARE_DIR="${PREFIX}/share/anagnosis"
APP_DESKTOP_DIR="${PREFIX}/share/applications"
ICON_BASE="${PREFIX}/share/icons/hicolor"

# Stop existing daemon cleanly if running
if command -v anagnosis >/dev/null 2>&1; then
  anagnosis --quit >/dev/null 2>&1 || true
elif [ -x "${BIN_DIR}/anagnosis" ]; then
  "${BIN_DIR}/anagnosis" --quit >/dev/null 2>&1 || true
fi

mkdir -p "${BIN_DIR}" "${SHARE_DIR}"

cp -f "${SCRIPT_DIR}/bin/anagnosis" "${BIN_DIR}/anagnosis"
chmod 0755 "${BIN_DIR}/anagnosis"

rm -rf "${SHARE_DIR}/app" "${SHARE_DIR}/browser-extension"
cp -R "${SCRIPT_DIR}/share/anagnosis/app" "${SHARE_DIR}/app"
cp -R "${SCRIPT_DIR}/share/anagnosis/browser-extension" "${SHARE_DIR}/browser-extension"
for meta in LICENSE THIRD-PARTY-NOTICES.md README.txt uninstall.sh; do
  if [ -f "${SCRIPT_DIR}/${meta}" ]; then
    cp -f "${SCRIPT_DIR}/${meta}" "${SHARE_DIR}/${meta}"
  elif [ -f "${SCRIPT_DIR}/share/anagnosis/${meta}" ]; then
    cp -f "${SCRIPT_DIR}/share/anagnosis/${meta}" "${SHARE_DIR}/${meta}"
  fi
done
if [ -f "${SHARE_DIR}/uninstall.sh" ]; then
  chmod 0755 "${SHARE_DIR}/uninstall.sh"
fi

if [ "${INSTALL_DESKTOP}" -eq 1 ]; then
  mkdir -p "${APP_DESKTOP_DIR}"
  sed "s|^Exec=anagnosis|Exec=${BIN_DIR}/anagnosis|g" \
    "${SCRIPT_DIR}/share/applications/anagnosis.desktop" > "${APP_DESKTOP_DIR}/anagnosis.desktop"
  for sz in 16 32 48 128 256; do
    src_icon="${SCRIPT_DIR}/share/icons/hicolor/${sz}x${sz}/apps/anagnosis.png"
    if [ -f "${src_icon}" ]; then
      mkdir -p "${ICON_BASE}/${sz}x${sz}/apps"
      cp -f "${src_icon}" "${ICON_BASE}/${sz}x${sz}/apps/anagnosis.png"
    fi
  done
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "${APP_DESKTOP_DIR}" >/dev/null 2>&1 || true
  fi
fi

if [ "${INSTALL_AUTOSTART}" -eq 1 ] && [ -n "${HOME:-}" ] && [ "${EUID:-$(id -u)}" -ne 0 ]; then
  AUTOSTART_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/autostart"
  mkdir -p "${AUTOSTART_DIR}"
  cat > "${AUTOSTART_DIR}/anagnosis.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Anagnosis
Comment=Offline RSVP speed reader (background tray host)
Exec=${BIN_DIR}/anagnosis --background
Icon=anagnosis
Terminal=false
X-GNOME-Autostart-enabled=true
EOF
fi

# Verify GTK3 + WebKit2GTK availability
WEBKIT_OK=0
if command -v python3 >/dev/null 2>&1; then
  if python3 -c "import gi; gi.require_version('Gtk','3.0');
for v in ('4.1','4.0'):
  try:
    gi.require_version('WebKit2', v); break
  except ValueError: pass
else: raise SystemExit(1)" >/dev/null 2>&1; then
    WEBKIT_OK=1
  fi
fi

# Optional GNOME Alt+Shift+R custom keybinding (works on both Wayland & X11)
if [ "${SETUP_GNOME_KEY}" = "ask" ] && [ "${NON_INTERACTIVE}" -eq 0 ] && command -v gsettings >/dev/null 2>&1; then
  if [[ "${XDG_CURRENT_DESKTOP:-}" == *GNOME* ]]; then
    read -r -p "Bind Alt+Shift+R in GNOME to pop up Anagnosis on selected text? [Y/n] " ans || ans="n"
    if [[ -z "${ans}" || "${ans}" =~ ^[Yy] ]]; then
      SETUP_GNOME_KEY="yes"
    else
      SETUP_GNOME_KEY="no"
    fi
  fi
fi

if [ "${SETUP_GNOME_KEY}" = "yes" ] && command -v gsettings >/dev/null 2>&1; then
  BASE_SCHEMA="org.gnome.settings-daemon.plugins.media-keys"
  KEY_PATH="/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/anagnosis/"
  CURRENT="$(gsettings get "${BASE_SCHEMA}" custom-keybindings 2>/dev/null || echo '[]')"
  if [[ "${CURRENT}" != *"${KEY_PATH}"* ]]; then
    if [ "${CURRENT}" = "@as []" ] || [ "${CURRENT}" = "[]" ]; then
      NEW_LIST="['${KEY_PATH}']"
    else
      NEW_LIST="${CURRENT%]}, '${KEY_PATH}']"
    fi
    gsettings set "${BASE_SCHEMA}" custom-keybindings "${NEW_LIST}" >/dev/null 2>&1 || true
  fi
  ITEM_SCHEMA="${BASE_SCHEMA}.custom-keybinding:${KEY_PATH}"
  gsettings set "${ITEM_SCHEMA}" name "Anagnosis Speed Reader" >/dev/null 2>&1 || true
  gsettings set "${ITEM_SCHEMA}" command "${BIN_DIR}/anagnosis --selection" >/dev/null 2>&1 || true
  gsettings set "${ITEM_SCHEMA}" binding "<Alt><Shift>r" >/dev/null 2>&1 || true
  echo "Bound Alt+Shift+R -> ${BIN_DIR}/anagnosis --selection in GNOME."
fi

# Optional Chrome / Chromium / Brave / Edge extension setup
if [ "${INSTALL_EXTENSION}" = "ask" ] && [ "${NON_INTERACTIVE}" -eq 0 ]; then
  read -r -p "Also open Chrome/Edge/Brave to install the browser extension now? [Y/n] " ext_ans || ext_ans="n"
  if [[ -z "${ext_ans}" || "${ext_ans}" =~ ^[Yy] ]]; then
    INSTALL_EXTENSION="yes"
  else
    INSTALL_EXTENSION="no"
  fi
fi

if [ "${INSTALL_EXTENSION}" = "yes" ]; then
  "${BIN_DIR}/anagnosis" --install-extension || true
fi

cat > "${SHARE_DIR}/install-receipt.json" <<EOF
{
  "product": "Anagnosis",
  "platform": "linux",
  "prefix": "${PREFIX}",
  "binaryPath": "${BIN_DIR}/anagnosis",
  "shareDir": "${SHARE_DIR}",
  "browserExtensionDir": "${SHARE_DIR}/browser-extension",
  "webkit2GtkDetected": $([ "${WEBKIT_OK}" -eq 1 ] && echo "true" || echo "false")
}
EOF

echo ""
echo "Anagnosis installed to ${PREFIX}"
echo "  Binary:            ${BIN_DIR}/anagnosis"
echo "  Browser extension: ${SHARE_DIR}/browser-extension"
if [[ ":${PATH}:" != *":${BIN_DIR}:"* ]]; then
  echo "  Note: Add ${BIN_DIR} to your PATH to run 'anagnosis' from any terminal."
fi
if [ "${WEBKIT_OK}" -ne 1 ]; then
  echo ""
  echo "Optional (recommended for native frameless tray popup):"
  echo "  Debian/Ubuntu: sudo apt install python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1 gir1.2-ayatanaappindicator3-0.1"
  echo "  Fedora:        sudo dnf install python3-gobject gtk3 webkit2gtk4.1 libayatana-appindicator-gtk3"
  echo "  Arch:          sudo pacman -S python-gobject gtk3 webkit2gtk-4.1 libayatana-appindicator"
fi
