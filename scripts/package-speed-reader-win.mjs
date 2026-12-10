#!/usr/bin/env node
/**
 * Build the Standalone Offline Windows Application and Single-File Bundled
 * Windows Installer for Anagnosis (`scripts/package-speed-reader-win.mjs`).
 *
 * Built directly from the shared RSVP speed-reader component
 * (`src/shared/speed-reader/{rsvp-core.mjs, speed-reader-component.mjs, speed-reader.css}`).
 *
 * Output in `--outdir <dir>`:
 *   - `Anagnosis-Setup-<version>-win-x64.exe` (single-file unsigned Windows installer)
 *   - `installer-receipt.json` (fileName, bytes, sha256, version, signed: false, smartScreenNote)
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function makeSpeedReaderPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const half = (size - 1) / 2;
  const rOuter = size * 0.44;
  const rInner = size * 0.25;
  const rCore = size * 0.09;
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x += 1) {
      const dx = Math.abs(x - half);
      const dy = Math.abs(y - half);
      const manhattan = dx + dy;
      const euclid = Math.hypot(dx, dy);
      let r = 14, g = 26, b = 32, a = 255;
      if (euclid > size * 0.485) {
        a = 0;
      } else if (manhattan <= rCore) {
        // Mint ORP focal core (#a4dfc0)
        r = 164; g = 223; b = 192;
      } else if (manhattan <= rInner) {
        // Soft obsidian-mint reticle ring
        r = 98; g = 168; b = 144;
      } else if (manhattan <= rOuter && Math.abs(manhattan - rOuter) <= Math.max(1.2, size * 0.055)) {
        // Subtle gold outer tuning diamond (#dcc68e)
        r = 220; g = 198; b = 142;
      } else {
        r = 18; g = 34; b = 42;
      }
      const px = row + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}

function makeMultiSizeIco(sizes = [16, 32, 48, 256]) {
  const pngs = sizes.map((s) => ({ size: s, buf: makeSpeedReaderPng(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(pngs.length, 4);

  const dirEntries = [];
  let offset = 6 + pngs.length * 16;
  for (const item of pngs) {
    const entry = Buffer.alloc(16);
    entry[0] = item.size >= 256 ? 0 : item.size;
    entry[1] = item.size >= 256 ? 0 : item.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(item.buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += item.buf.length;
  }
  return Buffer.concat([header, ...dirEntries, ...pngs.map((p) => p.buf)]);
}

function findCsc() {
  const winDir = process.env.WINDIR || "C:\\Windows";
  const candidates = [
    process.env.CSC_PATH,
    join(winDir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    join(winDir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ].filter(Boolean);
  const found = candidates.find((c) => existsSync(c));
  if (!found) {
    throw new Error("Windows .NET Framework csc.exe not found; set CSC_PATH.");
  }
  return found;
}

function runChecked(cmd, args, cwd = root) {
  const res = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(
      `${cmd} failed (exit ${res.status}):\n${res.stdout || ""}\n${res.stderr || ""}`.trim(),
    );
  }
  return res;
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export async function buildWindowsSpeedReaderInstaller({ outdir } = {}) {
  if (!outdir) {
    throw new Error("--outdir <directory> is required");
  }
  const resolvedOut = resolve(outdir);
  const sourceCommitRes = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  const sourceCommit = sourceCommitRes.status === 0 ? sourceCommitRes.stdout.trim() : null;
  const statusRes = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
  const sourceDirty = statusRes.status === 0 ? statusRes.stdout.trim().length > 0 : null;
  mkdirSync(resolvedOut, { recursive: true });

  const csc = findCsc();
  const version = String(pkg.version || "0.9.151").replace(/[^0-9.]/g, "") || "0.9.151";
  const workRoot = mkdtempSync(join(tmpdir(), "anagnosis-winpkg-"));
  const stage = join(workRoot, "stage");
  const appOut = join(stage, "app");
  const fontsOut = join(appOut, "fonts");
  mkdirSync(fontsOut, { recursive: true });

  try {
    const icoPath = join(workRoot, "speed-reader.ico");
    writeFileSync(icoPath, makeMultiSizeIco());

    const asmInfoPath = join(workRoot, "AssemblyInfo.cs");
    const fourPart = version.split(".").concat(["0", "0", "0"]).slice(0, 4).join(".");
    writeFileSync(
      asmInfoPath,
      [
        `[assembly: System.Reflection.AssemblyTitle("Anagnosis")]`,
        `[assembly: System.Reflection.AssemblyProduct("Anagnosis")]`,
        `[assembly: System.Reflection.AssemblyCompany("Anagnosis")]`,
        `[assembly: System.Reflection.AssemblyVersion("${fourPart}")]`,
        `[assembly: System.Reflection.AssemblyFileVersion("${fourPart}")]`,
        "",
      ].join("\n"),
      "utf8",
    );

    // 1. Bundle shared RSVP component + standalone app shell into self-contained classic script
    const winSrc = join(root, "packaging", "speed-reader-win");
    await build({
      entryPoints: [join(winSrc, "standalone-app.mjs")],
      outfile: join(appOut, "app.bundle.js"),
      bundle: true,
      format: "iife",
      platform: "browser",
      target: ["chrome120"],
      minify: true,
      legalComments: "inline",
      logLevel: "warning",
    });

    // 2. Copy offline HTML, CSS, shared speed-reader.css, and vendored SIL OFL fonts
    copyFileSync(join(winSrc, "index.html"), join(appOut, "index.html"));
    copyFileSync(join(winSrc, "standalone.css"), join(appOut, "standalone.css"));
    copyFileSync(
      join(root, "src", "shared", "speed-reader", "speed-reader.css"),
      join(appOut, "speed-reader.css"),
    );
    writeFileSync(join(appOut, "launch-doc.js"), "window.__ANAGNOSIS_LAUNCH_DOC = null;\n", "utf8");

    const fontsSrc = join(root, "assets", "fonts");
    for (const fontName of ["instrument-sans.woff2", "instrument-serif.woff2", "geist-mono.woff2"]) {
      copyFileSync(join(fontsSrc, fontName), join(fontsOut, fontName));
    }

    if (existsSync(join(root, "THIRD-PARTY-NOTICES.md"))) {
      copyFileSync(join(root, "THIRD-PARTY-NOTICES.md"), join(stage, "THIRD-PARTY-NOTICES.md"));
    }

    writeFileSync(
      join(stage, "README.txt"),
      [
        `Anagnosis ${version} (Windows 10 / 11 64-bit, Offline Edition)`,
        "",
        "Overview:",
        "- Standalone offline RSVP speed reader for long-form agent output and text.",
        "- Runs 100% offline with vendored SIL OFL fonts, zero account requirement, and zero network connections.",
        "- Unsigned build: Windows SmartScreen may warn on first launch of the installer ('Windows protected your PC' -> More info -> Run anyway).",
        "",
        "Reading controls:",
        "- Press-point start: hold left mouse button completely still on any word for 2 seconds on desktop (mint underline from 400 ms; moving earlier selects text normally), or 320 ms on touch (with Copy and Select text on the paused bar).",
        "- 4-way directional wheel while engaged: release in center to pause; push UP and release to Lock-In hands-free (mint at rest); pull DOWN and release to pause with the controls drawer open; drag LEFT/RIGHT to scrub word by word (~1 word per 4 px, gold + whisper lane; return to center resumes).",
        "- LOCKED interrupts: Space or ▶ toggles hands-free LOCKED reading; first click anywhere pauses and swallows the click; second outside click dismisses; Esc dismisses in one; focused typing pauses without swallowing keys.",
        "- Contextual scroll wheel & sticky speed: scroll wheel adjusts WPM (±25 WPM per detent, 100-1000 WPM, saved stickily to local offline storage) while LOCKED or engaged, and steps ±1 word over the lens while PAUSED.",
        "- Sentinels & scrub: fenced code blocks and tables collapse into semantic sentinel cards (CODE / TABLE) that auto-pause on arrival; right-drag (~1 word per 4 px), progress rail, and Left/Right/Shift-Arrow keys also scrub.",
        "",
        "Uninstall:",
        "- Open Windows Settings -> Apps -> Installed Apps -> Anagnosis -> Uninstall, or run Uninstall.exe.",
        "",
      ].join("\r\n"),
      "utf8",
    );

    // 3. Compile native 64-bit Anagnosis.exe and Uninstall.exe (/debug- ensures zero machine PDB paths)
    const appExe = join(stage, "Anagnosis.exe");
    runChecked(csc, [
      "/nologo",
      "/target:winexe",
      "/platform:x64",
      "/debug-",
      "/optimize+",
      `/win32icon:${icoPath}`,
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
      `/out:${appExe}`,
      join(winSrc, "SpeedReaderApp.cs"),
      asmInfoPath,
    ]);

    const uninstallExe = join(stage, "Uninstall.exe");
    runChecked(csc, [
      "/nologo",
      "/target:winexe",
      "/platform:x64",
      "/debug-",
      "/optimize+",
      `/win32icon:${icoPath}`,
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
      `/out:${uninstallExe}`,
      join(winSrc, "SpeedReaderUninstall.cs"),
      asmInfoPath,
    ]);

    // 4. Scrub staged tree for zero machine/user/path leaks before archiving
    runChecked(process.execPath, [join(root, "scripts", "release-scrub.mjs"), stage]);

    // 5. Pack staged application directory into payload.zip
    const payloadZip = join(workRoot, "payload.zip");
    runChecked("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${stage.replace(/'/g, "''")}', '${payloadZip.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
    ]);

    // 6. Compile single-file bundled Windows installer .exe with embedded payload.zip
    const installerFileName = `Anagnosis-Setup-${version}-win-x64.exe`;
    const installerPath = join(resolvedOut, installerFileName);
    if (existsSync(installerPath)) rmSync(installerPath, { force: true });

    runChecked(csc, [
      "/nologo",
      "/target:winexe",
      "/platform:x64",
      "/debug-",
      "/optimize+",
      `/win32icon:${icoPath}`,
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
      "/r:System.IO.Compression.dll",
      "/r:System.IO.Compression.FileSystem.dll",
      `/res:${payloadZip},Anagnosis.Payload.zip`,
      `/out:${installerPath}`,
      join(winSrc, "SpeedReaderSetup.cs"),
      asmInfoPath,
    ]);

    const embeddedHashes = {
      "app/app.bundle.js": sha256File(join(appOut, "app.bundle.js")),
      "app/speed-reader.css": sha256File(join(appOut, "speed-reader.css")),
      "app/standalone.css": sha256File(join(appOut, "standalone.css")),
    };
    const bytes = statSync(installerPath).size;
    const sha256 = sha256File(installerPath);

    const receipt = {
      product: "Anagnosis",
      version,
      platform: "win32-x64",
      fileName: installerFileName,
      bytes,
      sha256,
      signed: false,
      smartScreenNote:
        "Unsigned build; Windows SmartScreen may display an unrecognized-app prompt ('More info' -> 'Run anyway') on downloaded binaries.",
      offline: true,
      requiresAccount: false,
      requiresNetwork: false,
      sourceCommit,
      sourceDirty,
      embeddedHashes,
    };

    writeFileSync(join(resolvedOut, "installer-receipt.json"), JSON.stringify(receipt, null, 2) + "\n", "utf8");
    return { installerPath, receipt };
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  let outdir = join(root, "dist", "speed-reader-win");
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--outdir" && argv[i + 1]) {
      outdir = argv[++i];
    }
  }
  return { outdir };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { outdir } = parseCliArgs(process.argv.slice(2));
  const { installerPath, receipt } = await buildWindowsSpeedReaderInstaller({ outdir });
  console.log(`Built ${receipt.fileName} (${receipt.bytes.toLocaleString()} bytes, sha256=${receipt.sha256}) -> ${installerPath}`);
}
