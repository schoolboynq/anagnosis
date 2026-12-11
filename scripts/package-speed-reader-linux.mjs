#!/usr/bin/env node
/**
 * Cross-platform Linux Release Packager for Anagnosis (`scripts/package-speed-reader-linux.mjs`).
 *
 * Runs cleanly on Linux, macOS, and Windows (Node.js + esbuild only; zero dpkg-deb or tar required).
 * Produces:
 *   - `Anagnosis-<version>-linux.tar.gz` (portable tarball with `install.sh` & `uninstall.sh`)
 *   - `anagnosis_<version>_all.deb` (Debian/Ubuntu/Mint/Pop!_OS package, works on x86_64 & arm64)
 *   - `linux-receipt.json` (SHA-256 hashes, byte counts, offline & source-commit metadata)
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { buildStandaloneExtension, makeAnagnosisPng } from "./build-extension.mjs";
import { scrubRelease } from "./release-scrub.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

// Fixed timestamp for deterministic tar/ar headers (2026-01-01T00:00:00Z)
const FIXED_MTIME = 1767225600;

function sha256Buf(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function md5Buf(buf) {
  return createHash("md5").update(buf).digest("hex");
}

function toLfBuffer(text) {
  return Buffer.from(String(text).replace(/\r\n/g, "\n"), "utf8");
}

function writeTarString(buf, offset, length, value) {
  const bytes = Buffer.from(value, "utf8");
  bytes.copy(buf, offset, 0, Math.min(length, bytes.length));
}

function writeTarOctal(buf, offset, length, num) {
  const oct = Math.max(0, Math.floor(num)).toString(8);
  const padded = oct.padStart(length - 1, "0").slice(-(length - 1));
  buf.write(padded + "\0", offset, length, "ascii");
}

function splitTarPath(fullPath) {
  if (Buffer.byteLength(fullPath, "utf8") <= 100) {
    return { prefix: "", name: fullPath };
  }
  const idx = fullPath.lastIndexOf("/");
  if (idx > 0) {
    const prefix = fullPath.slice(0, idx);
    const name = fullPath.slice(idx + 1);
    if (Buffer.byteLength(prefix, "utf8") <= 155 && Buffer.byteLength(name, "utf8") <= 100) {
      return { prefix, name };
    }
  }
  throw new Error(`Tar entry path too long for USTAR: ${fullPath}`);
}

/**
 * Build a deterministic POSIX USTAR tar buffer from `entries`.
 * Each entry: `{ name, mode, typeflag, data }`.
 */
export function buildUstarTar(entries) {
  const chunks = [];
  for (const entry of entries) {
    const typeflag = entry.typeflag || "0";
    const data = typeflag === "5" ? Buffer.alloc(0) : Buffer.from(entry.data || Buffer.alloc(0));
    const { prefix, name } = splitTarPath(entry.name);

    const header = Buffer.alloc(512, 0);
    writeTarString(header, 0, 100, name);
    writeTarOctal(header, 100, 8, entry.mode ?? (typeflag === "5" ? 0o755 : 0o644));
    writeTarOctal(header, 108, 8, 0);
    writeTarOctal(header, 116, 8, 0);
    writeTarOctal(header, 124, 12, data.length);
    writeTarOctal(header, 136, 12, FIXED_MTIME);
    header.fill(0x20, 148, 156); // spaces while computing checksum
    header.write(typeflag, 156, 1, "ascii");
    writeTarString(header, 257, 6, "ustar\0");
    writeTarString(header, 263, 2, "00");
    writeTarString(header, 265, 32, "root");
    writeTarString(header, 297, 32, "root");
    writeTarOctal(header, 329, 8, 0);
    writeTarOctal(header, 337, 8, 0);
    if (prefix) writeTarString(header, 345, 155, prefix);

    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    const chk = sum.toString(8).padStart(6, "0");
    header.write(chk + "\0 ", 148, 8, "ascii");

    chunks.push(header);
    if (data.length > 0) {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0)); // two zero blocks end archive
  return Buffer.concat(chunks);
}

/**
 * Build a deterministic GNU/Debian `ar` archive (`.deb`).
 */
export function buildArArchive(members) {
  const chunks = [Buffer.from("!<arch>\n", "ascii")];
  for (const m of members) {
    const data = Buffer.from(m.data);
    const header = Buffer.alloc(60, 0x20);
    header.write(m.name.slice(0, 16), 0, "ascii");
    header.write(String(FIXED_MTIME).slice(0, 12), 16, "ascii");
    header.write("0", 28, "ascii");
    header.write("0", 34, "ascii");
    header.write((m.mode || "100644").slice(0, 8), 40, "ascii");
    header.write(String(data.length).slice(0, 10), 48, "ascii");
    header.write("`\n", 58, "ascii");
    chunks.push(header, data);
    if (data.length % 2 === 1) chunks.push(Buffer.from("\n", "ascii"));
  }
  return Buffer.concat(chunks);
}

function collectFilesRecursively(dir, relPrefix = "") {
  const out = [];
  const items = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const item of items) {
    const full = join(dir, item.name);
    const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      out.push(...collectFilesRecursively(full, rel));
    } else if (item.isFile()) {
      out.push({ rel, full });
    }
  }
  return out;
}

function expandDirEntries(fileEntries) {
  const dirSet = new Set();
  for (const f of fileEntries) {
    const parts = f.name.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const dirPath = parts.slice(0, i).join("/") + "/";
      if (dirPath !== "./") dirSet.add(dirPath);
    }
  }
  const dirs = Array.from(dirSet)
    .sort()
    .map((name) => ({ name, mode: 0o755, typeflag: "5", data: Buffer.alloc(0) }));
  return [...dirs, ...fileEntries];
}

export async function buildLinuxSpeedReaderRelease({ outdir, extOutdir } = {}) {
  const resolvedOut = resolve(outdir || join(root, "dist", "speed-reader-linux"));
  const resolvedExtOut = extOutdir ? resolve(extOutdir) : null;

  const sourceCommitRes = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  const sourceCommit = sourceCommitRes.status === 0 ? sourceCommitRes.stdout.trim() : null;
  const statusRes = spawnSync("git", ["status", "--porcelain", "--", ".", ":!dist"], {
    cwd: root,
    encoding: "utf8",
  });
  const sourceDirty = statusRes.status === 0 ? statusRes.stdout.trim().length > 0 : null;

  mkdirSync(resolvedOut, { recursive: true });

  const version = String(pkg.version || "0.12.0").replace(/[^0-9.]/g, "") || "0.12.0";
  const workRoot = mkdtempSync(join(tmpdir(), "anagnosis-linuxpkg-"));
  const stage = join(workRoot, "stage");
  const binOut = join(stage, "bin");
  const shareOut = join(stage, "share", "anagnosis");
  const appOut = join(shareOut, "app");
  const fontsOut = join(appOut, "fonts");
  const stageExtOut = join(shareOut, "browser-extension");
  const desktopOut = join(stage, "share", "applications");
  mkdirSync(binOut, { recursive: true });
  mkdirSync(fontsOut, { recursive: true });
  mkdirSync(desktopOut, { recursive: true });

  try {
    const winSrc = join(root, "packaging", "speed-reader-win");
    const linuxSrc = join(root, "packaging", "speed-reader-linux");

    // 1. Bundle shared Reader Window & frameless Popup JS
    await build({
      entryPoints: [join(winSrc, "standalone-app.mjs")],
      outfile: join(appOut, "app.bundle.js"),
      bundle: true,
      format: "iife",
      platform: "browser",
      target: ["chrome120", "safari16"],
      minify: true,
      legalComments: "inline",
      logLevel: "warning",
    });

    await build({
      entryPoints: [join(winSrc, "popup-app.mjs")],
      outfile: join(appOut, "popup.bundle.js"),
      bundle: true,
      format: "iife",
      platform: "browser",
      target: ["chrome120", "safari16"],
      minify: true,
      legalComments: "inline",
      logLevel: "warning",
    });

    // 2. Copy shared offline HTML, CSS, and vendored SIL OFL fonts
    copyFileSync(join(winSrc, "index.html"), join(appOut, "index.html"));
    copyFileSync(join(winSrc, "standalone.css"), join(appOut, "standalone.css"));
    copyFileSync(join(winSrc, "popup.html"), join(appOut, "popup.html"));
    copyFileSync(join(winSrc, "popup.css"), join(appOut, "popup.css"));
    copyFileSync(
      join(root, "src", "shared", "speed-reader", "speed-reader.css"),
      join(appOut, "speed-reader.css"),
    );
    writeFileSync(join(appOut, "launch-doc.js"), "window.__ANAGNOSIS_LAUNCH_DOC = null;\n", "utf8");

    const fontsSrc = join(root, "assets", "fonts");
    for (const fontName of ["instrument-sans.woff2", "instrument-serif.woff2", "geist-mono.woff2"]) {
      copyFileSync(join(fontsSrc, fontName), join(fontsOut, fontName));
    }

    // 3. Bundle standalone Chrome/Edge/Brave extension inside share/anagnosis/browser-extension
    await buildStandaloneExtension({ outdir: stageExtOut, version, writeZip: false, runScrub: false });
    if (resolvedExtOut) {
      await buildStandaloneExtension({ outdir: resolvedExtOut, version, writeZip: true, runScrub: true });
    }

    // 4. Write Linux executable, desktop entry, icons, and install/uninstall scripts (strict LF)
    const pySrc = readFileSync(join(linuxSrc, "anagnosis.py"), "utf8").replace(
      /APP_VERSION\s*=\s*"[^"]+"/,
      `APP_VERSION = "${version}"`,
    );
    writeFileSync(join(binOut, "anagnosis"), toLfBuffer(pySrc));
    writeFileSync(
      join(desktopOut, "anagnosis.desktop"),
      toLfBuffer(readFileSync(join(linuxSrc, "anagnosis.desktop"), "utf8")),
    );
    writeFileSync(
      join(stage, "install.sh"),
      toLfBuffer(readFileSync(join(linuxSrc, "install.sh"), "utf8")),
    );
    writeFileSync(
      join(stage, "uninstall.sh"),
      toLfBuffer(readFileSync(join(linuxSrc, "uninstall.sh"), "utf8")),
    );

    for (const sz of [16, 32, 48, 128, 256]) {
      const iconDir = join(stage, "share", "icons", "hicolor", `${sz}x${sz}`, "apps");
      mkdirSync(iconDir, { recursive: true });
      writeFileSync(join(iconDir, "anagnosis.png"), makeAnagnosisPng(sz));
    }

    if (existsSync(join(root, "LICENSE"))) {
      writeFileSync(join(shareOut, "LICENSE"), toLfBuffer(readFileSync(join(root, "LICENSE"), "utf8")));
    }
    if (existsSync(join(root, "THIRD-PARTY-NOTICES.md"))) {
      writeFileSync(
        join(shareOut, "THIRD-PARTY-NOTICES.md"),
        toLfBuffer(readFileSync(join(root, "THIRD-PARTY-NOTICES.md"), "utf8")),
      );
    }

    writeFileSync(
      join(shareOut, "README.txt"),
      toLfBuffer(
        [
          `Anagnosis ${version} (Linux — Offline RSVP Speed Reader)`,
          "",
          "Quick install (per-user under ~/.local, no sudo required):",
          "  ./install.sh",
          "",
          "Debian / Ubuntu / Pop!_OS / Mint (.deb package):",
          `  sudo apt install ./anagnosis_${version}_all.deb`,
          "",
          "System dependencies (for native frameless WebKit2GTK popup & tray icon):",
          "  Debian/Ubuntu: sudo apt install python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1 gir1.2-ayatanaappindicator3-0.1 gir1.2-atspi-2.0 xclip",
          "  Fedora:        sudo dnf install python3-gobject gtk3 webkit2gtk4.1 libayatana-appindicator-gtk3 at-spi2-core xclip",
          "  Arch Linux:    sudo pacman -S python-gobject gtk3 webkit2gtk-4.1 libayatana-appindicator at-spi2-core xclip",
          "",
          "Usage:",
          "  anagnosis                      Start background tray host",
          "  anagnosis --open-window        Open full offline Reader Window (21 themes)",
          "  anagnosis --selection          Pop up RSVP reader on active selection / clipboard",
          "  anagnosis --clipboard          Pop up RSVP reader on clipboard text",
          "  anagnosis <file.md|file.txt>   Open a local document in the Reader Window",
          "  anagnosis --install-extension  Copy Chrome/Edge extension path & open extensions page",
          "  anagnosis --quit               Stop background tray daemon",
          "",
          "X11 vs Wayland:",
          "- X11: Built-in global Alt+Shift+R hotkey and 2-second still left-button hold (AT-SPI2 / PRIMARY selection).",
          "- Wayland: Bind Alt+Shift+R in your desktop shortcut settings to 'anagnosis --selection' (GNOME users can let install.sh bind it automatically).",
          "- Chrome / Chromium / Brave / Edge: Load the bundled browser-extension/ folder for native 2-second hold & live word highlighting on both X11 and Wayland.",
          "",
          "100% offline: vendored SIL OFL fonts, zero telemetry, zero network requests.",
          "",
        ].join("\n"),
      ),
    );

    // 5. Release scrub check BEFORE archiving
    const scrubFindings = scrubRelease(stage);
    if (scrubFindings.length > 0) {
      const detail = scrubFindings
        .map((f) => `  ${f.file}: ${f.what}${f.count > 1 ? ` (${f.count} places)` : ""}`)
        .join("\n");
      throw new Error(`release-scrub failed on Linux staging payload:\n${detail}`);
    }

    // 6. Build portable .tar.gz (`anagnosis-<version>-linux/...`)
    const stageFiles = collectFilesRecursively(stage);
    const tarRoot = `anagnosis-${version}-linux`;
    const tarFileEntries = stageFiles.map(({ rel, full }) => {
      const isExec = rel === "bin/anagnosis" || rel === "install.sh" || rel === "uninstall.sh";
      return {
        name: `${tarRoot}/${rel}`,
        mode: isExec ? 0o755 : 0o644,
        typeflag: "0",
        data: readFileSync(full),
      };
    });
    const tarEntries = expandDirEntries(tarFileEntries);
    const tarGzBuf = gzipSync(buildUstarTar(tarEntries), { level: 9 });
    const tarFileName = `Anagnosis-${version}-linux.tar.gz`;
    const tarOutPath = join(resolvedOut, tarFileName);
    writeFileSync(tarOutPath, tarGzBuf);

    // 7. Build Debian/Ubuntu .deb (`anagnosis_<version>_all.deb`)
    const debDataFiles = [];
    const md5Lines = [];
    let installedBytes = 0;

    for (const { rel, full } of stageFiles) {
      if (rel === "install.sh" || rel === "uninstall.sh") continue;
      const data = readFileSync(full);
      installedBytes += data.length;
      const usrRel = `usr/${rel}`;
      const isExec = rel === "bin/anagnosis";
      debDataFiles.push({
        name: `./${usrRel}`,
        mode: isExec ? 0o755 : 0o644,
        typeflag: "0",
        data,
      });
      md5Lines.push(`${md5Buf(data)}  ${usrRel}`);
    }

    const installedSizeKb = Math.max(1, Math.ceil(installedBytes / 1024));
    const controlText = [
      "Package: anagnosis",
      `Version: ${version}`,
      "Section: utils",
      "Priority: optional",
      "Architecture: all",
      `Installed-Size: ${installedSizeKb}`,
      "Maintainer: Anagnosis Contributors <noreply@anagnosis.local>",
      "Depends: python3 (>= 3.8), python3-gi, gir1.2-gtk-3.0, gir1.2-webkit2-4.1 | gir1.2-webkit2-4.0",
      "Recommends: gir1.2-ayatanaappindicator3-0.1 | gir1.2-appindicator3-0.1, gir1.2-atspi-2.0, xclip | wl-clipboard",
      "Description: Offline RSVP speed reader for web pages and desktop output",
      " Anagnosis is a 100% offline RSVP (rapid serial visual presentation) speed",
      " reader with ORP anchoring, 21 WCAG AA+ colour schemes, sentinel cards for",
      " code and tables, a frameless WebKit2GTK popup, system tray host, and",
      " bundled standalone Chrome/Edge browser extension.",
      "",
    ].join("\n");

    const postinstText = [
      "#!/bin/sh",
      "set -e",
      "if command -v update-desktop-database >/dev/null 2>&1; then",
      "  update-desktop-database /usr/share/applications >/dev/null 2>&1 || true",
      "fi",
      "if command -v gtk-update-icon-cache >/dev/null 2>&1; then",
      "  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor >/dev/null 2>&1 || true",
      "fi",
      "exit 0",
      "",
    ].join("\n");

    const prermText = [
      "#!/bin/sh",
      "set -e",
      "if command -v anagnosis >/dev/null 2>&1; then",
      "  anagnosis --quit >/dev/null 2>&1 || true",
      "fi",
      "exit 0",
      "",
    ].join("\n");

    const controlTarGz = gzipSync(
      buildUstarTar([
        { name: "./", mode: 0o755, typeflag: "5", data: Buffer.alloc(0) },
        { name: "./control", mode: 0o644, typeflag: "0", data: toLfBuffer(controlText) },
        { name: "./md5sums", mode: 0o644, typeflag: "0", data: toLfBuffer(md5Lines.join("\n") + "\n") },
        { name: "./postinst", mode: 0o755, typeflag: "0", data: toLfBuffer(postinstText) },
        { name: "./prerm", mode: 0o755, typeflag: "0", data: toLfBuffer(prermText) },
      ]),
      { level: 9 },
    );

    const dataTarGz = gzipSync(
      buildUstarTar([
        { name: "./", mode: 0o755, typeflag: "5", data: Buffer.alloc(0) },
        ...expandDirEntries(debDataFiles),
      ]),
      { level: 9 },
    );

    const debBuf = buildArArchive([
      { name: "debian-binary", data: Buffer.from("2.0\n", "ascii"), mode: "100644" },
      { name: "control.tar.gz", data: controlTarGz, mode: "100644" },
      { name: "data.tar.gz", data: dataTarGz, mode: "100644" },
    ]);
    const debFileName = `anagnosis_${version}_all.deb`;
    const debOutPath = join(resolvedOut, debFileName);
    writeFileSync(debOutPath, debBuf);

    // 8. Write Linux receipt JSON
    const receipt = {
      product: "Anagnosis",
      version,
      platform: "linux-any",
      architectures: ["x86_64", "arm64"],
      offline: true,
      requiresAccount: false,
      requiresNetwork: false,
      backgroundTrayHost: true,
      browserExtensionBundled: true,
      sourceCommit,
      sourceDirty,
      packages: {
        tarGz: {
          fileName: tarFileName,
          bytes: statSync(tarOutPath).size,
          sha256: sha256Buf(tarGzBuf),
        },
        deb: {
          fileName: debFileName,
          bytes: statSync(debOutPath).size,
          sha256: sha256Buf(debBuf),
        },
      },
    };
    const receiptPath = join(resolvedOut, "linux-receipt.json");
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");

    return { tarOutPath, debOutPath, receiptPath, receipt };
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let outdir = join(root, "dist", "speed-reader-linux");
  let extOutdir = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--outdir" && args[i + 1]) outdir = args[++i];
    if (args[i] === "--ext-outdir" && args[i + 1]) extOutdir = args[++i];
  }
  const res = await buildLinuxSpeedReaderRelease({ outdir, extOutdir });
  console.log(
    `Built Linux release ${res.receipt.version}:\n` +
      `  ${res.receipt.packages.tarGz.fileName} (${res.receipt.packages.tarGz.bytes.toLocaleString()} bytes, sha256=${res.receipt.packages.tarGz.sha256})\n` +
      `  ${res.receipt.packages.deb.fileName} (${res.receipt.packages.deb.bytes.toLocaleString()} bytes, sha256=${res.receipt.packages.deb.sha256})`,
  );
}
