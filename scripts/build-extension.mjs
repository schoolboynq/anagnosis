#!/usr/bin/env node
/**
 * Cross-platform standalone builder for the Anagnosis Chrome / Edge MV3 Extension
 * (`scripts/build-extension.mjs`).
 *
 * Works on Windows, macOS, and Linux with Node.js only (no .NET / Windows toolchain required).
 *
 * Output in `--outdir <dir>` (default `dist/anagnosis-chrome-ext`):
 *   - Unpacked Manifest V3 extension ready for "Load unpacked"
 *   - `Anagnosis-Chrome-Extension-<version>.zip` (standalone downloadable ZIP archive)
 *   - `extension-receipt.json` (version, zipName, bytes, sha256, fileHashes)
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, deflateSync } from "node:zlib";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

export function crc32(buf) {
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

export function makeAnagnosisPng(size) {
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
        r = 164; g = 223; b = 192;
      } else if (manhattan <= rInner) {
        r = 98; g = 168; b = 144;
      } else if (manhattan <= rOuter && Math.abs(manhattan - rOuter) <= Math.max(1.2, size * 0.055)) {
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

function collectFilesRecursive(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFilesRecursive(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

/**
 * Pure zero-dependency deterministic ZIP archive creator (cross-platform).
 */
function createZipFromDirectory(sourceDir, outZipPath, excludeNames = new Set()) {
  const files = collectFilesRecursive(sourceDir).filter(
    (f) => !excludeNames.has(relative(sourceDir, f).replace(/\\/g, "/")),
  );
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const fullPath of files) {
    const relName = relative(sourceDir, fullPath).replace(/\\/g, "/");
    const nameBuf = Buffer.from(relName, "utf8");
    const raw = readFileSync(fullPath);
    const compressed = deflateRawSync(raw, { level: 9 });
    const sum = crc32(raw);

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0, 6);
    localHdr.writeUInt16LE(8, 8); // deflate
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0x21, 12);
    localHdr.writeUInt32LE(sum, 14);
    localHdr.writeUInt32LE(compressed.length, 18);
    localHdr.writeUInt32LE(raw.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localParts.push(localHdr, nameBuf, compressed);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0, 8);
    centralHdr.writeUInt16LE(8, 10);
    centralHdr.writeUInt16LE(0, 12);
    centralHdr.writeUInt16LE(0x21, 14);
    centralHdr.writeUInt32LE(sum, 16);
    centralHdr.writeUInt32LE(compressed.length, 20);
    centralHdr.writeUInt32LE(raw.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(offset, 42);

    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  writeFileSync(outZipPath, Buffer.concat([...localParts, centralBuf, eocd]));
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export async function buildStandaloneExtension({
  outdir = join(root, "dist", "anagnosis-chrome-ext"),
  version = String(pkg.version || "0.11.0").replace(/[^0-9.]/g, "") || "0.11.0",
  writeZip = true,
  runScrub = true,
} = {}) {
  const targetDir = resolve(outdir);
  rmSync(targetDir, { recursive: true, force: true });

  const extFonts = join(targetDir, "fonts");
  const extIcons = join(targetDir, "icons");
  mkdirSync(extFonts, { recursive: true });
  mkdirSync(extIcons, { recursive: true });

  const extSrc = join(root, "extension");
  const winSrc = join(root, "packaging", "speed-reader-win");

  await build({
    entryPoints: [join(extSrc, "src", "background.mjs")],
    outfile: join(targetDir, "background.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome120"],
    minify: true,
    legalComments: "inline",
    logLevel: "warning",
  });

  await build({
    entryPoints: [join(extSrc, "src", "content.mjs")],
    outfile: join(targetDir, "content.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome120"],
    minify: true,
    legalComments: "inline",
    logLevel: "warning",
  });

  await build({
    entryPoints: [join(extSrc, "src", "popup.mjs")],
    outfile: join(targetDir, "popup.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome120"],
    minify: true,
    legalComments: "inline",
    logLevel: "warning",
  });

  await build({
    entryPoints: [join(extSrc, "src", "reader.mjs")],
    outfile: join(targetDir, "reader.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["chrome120"],
    minify: true,
    legalComments: "inline",
    logLevel: "warning",
  });

  const manifest = JSON.parse(readFileSync(join(extSrc, "manifest.json"), "utf8"));
  manifest.version = version;
  writeFileSync(join(targetDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

  copyFileSync(join(extSrc, "src", "popup.html"), join(targetDir, "popup.html"));
  copyFileSync(join(extSrc, "src", "popup.css"), join(targetDir, "popup.css"));

  // Combine shared speed-reader CSS + defensive extension isolation overrides
  const baseCss = readFileSync(join(root, "src", "shared", "speed-reader", "speed-reader.css"), "utf8");
  const overridesCss = readFileSync(join(extSrc, "src", "content-overrides.css"), "utf8");
  writeFileSync(join(targetDir, "content.css"), `${baseCss}\n\n${overridesCss}\n`, "utf8");

  // Built-in standalone Scratchpad Reader page (`reader.html` + stylesheets)
  const readerHtml = readFileSync(join(winSrc, "index.html"), "utf8")
    .replace("<body>", '<body data-manual-boot="true">')
    .replace('  <script src="./launch-doc.js"></script>\n', "")
    .replace('  <script src="./launch-doc.js"></script>\r\n', "")
    .replace('./app.bundle.js', "./reader.js");
  writeFileSync(join(targetDir, "reader.html"), readerHtml, "utf8");
  copyFileSync(join(winSrc, "standalone.css"), join(targetDir, "standalone.css"));
  copyFileSync(join(root, "src", "shared", "speed-reader", "speed-reader.css"), join(targetDir, "speed-reader.css"));

  const fontsSrc = join(root, "assets", "fonts");
  for (const fontName of ["instrument-sans.woff2", "instrument-serif.woff2", "geist-mono.woff2"]) {
    copyFileSync(join(fontsSrc, fontName), join(extFonts, fontName));
  }
  for (const size of [16, 32, 48, 128]) {
    writeFileSync(join(extIcons, `icon-${size}.png`), makeAnagnosisPng(size));
  }

  if (runScrub) {
    const scrubRes = spawnSync(process.execPath, [join(root, "scripts", "release-scrub.mjs"), targetDir], {
      cwd: root,
      encoding: "utf8",
    });
    if (scrubRes.status !== 0) {
      throw new Error(`release-scrub failed on extension:\n${scrubRes.stdout}\n${scrubRes.stderr}`);
    }
  }

  let zipPath = null;
  let zipName = null;
  let zipBytes = 0;
  let zipSha256 = null;

  if (writeZip) {
    zipName = `Anagnosis-Chrome-Extension-${version}.zip`;
    zipPath = join(targetDir, zipName);
    createZipFromDirectory(targetDir, zipPath, new Set([zipName, "extension-receipt.json"]));
    zipBytes = statSync(zipPath).size;
    zipSha256 = sha256File(zipPath);

    const receipt = {
      product: "Anagnosis Chrome / Edge Extension",
      version,
      manifestVersion: 3,
      standalone: true,
      offline: true,
      requiresDesktopApp: false,
      zipFile: zipName,
      zipBytes,
      zipSha256,
      files: {
        "background.js": sha256File(join(targetDir, "background.js")),
        "content.js": sha256File(join(targetDir, "content.js")),
        "content.css": sha256File(join(targetDir, "content.css")),
        "popup.js": sha256File(join(targetDir, "popup.js")),
        "reader.js": sha256File(join(targetDir, "reader.js")),
      },
    };
    writeFileSync(join(targetDir, "extension-receipt.json"), JSON.stringify(receipt, null, 2) + "\n", "utf8");
  }

  return { targetDir, zipPath, zipName, zipBytes, zipSha256 };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  let outdir = join(root, "dist", "anagnosis-chrome-ext");
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--outdir" && args[i + 1]) outdir = args[++i];
  }
  const res = await buildStandaloneExtension({ outdir, writeZip: true, runScrub: true });
  console.log(`Built ${res.zipName} (${res.zipBytes.toLocaleString()} bytes, sha256=${res.zipSha256}) -> ${res.zipPath}`);
}
