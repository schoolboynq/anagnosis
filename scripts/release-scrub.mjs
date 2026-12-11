#!/usr/bin/env node
/**
 * A release says nothing about the machine or the person that built it.
 *
 *   node scripts/release-scrub.mjs <release-directory>
 *
 *   node scripts/release-scrub.mjs --tracked [<repository>]
 *
 * Looks through every text file of a packaged release for what only the build machine knows: the home folder of
 * whoever built it, their user name where it is distinctive, the computer's name, the email and name git signs with,
 * the computer's addresses on its network, any absolute home-folder path at all, source maps that point outside the
 * repository, key material, and personal data files that never belong in a release. Nothing personal is written in
 * this script: what it looks for is read from the machine it runs on, and a finding names the kind of thing found,
 * never the thing itself. `scripts/package-speed-reader-win.mjs` runs it and refuses to finish a package that fails.
 * With --tracked it looks through the repository's tracked files for the same machine's own marks.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, hostname, networkInterfaces, userInfo } from "node:os";
import { extname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

const BINARY = new Set([".exe", ".dll", ".deb", ".node", ".onnx", ".wasm", ".jpg", ".jpeg", ".png", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".zip", ".gz", ".tgz", ".pdb", ".bin", ".pak", ".dat", ".pb"]);
/** Files that hold personal settings or secrets. None belongs in a release. */
const DATA_FILES = /(?:^|[\\/])(?:\.env|secret|[^\\/]+\.sqlite(?:-wal|-shm)?|[^\\/]+-key\.pem|[^\\/]+\.key|keys\.json|cert\.pem|github-token|github\.json)$/i;
/** Names too ordinary to look for alone: they are words a program uses anyway. */
const ORDINARY = new Set(["user", "users", "admin", "administrator", "root", "runner", "build", "builder", "node", "test", "tester", "dev", "developer", "home", "guest", "default", "public", "ubuntu", "docker", "app", "code", "work"]);
const ANY_HOME = /(?:[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2}(?!Public\b|Default\b|All Users\b)[A-Za-z0-9_.-]+[\\/])|(?:(?<![A-Za-z0-9_.-])\/home\/[a-z_][a-z0-9_.-]*\/)|(?:(?<![A-Za-z0-9_.-])\/Users\/[A-Za-z0-9_.-]+\/)/g;
/** Private keys and common API/service token formats. */
const KEY_MATERIAL = /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|\bsk-ant-[A-Za-z0-9_-]{24,}|\bsk-or-v1-[A-Za-z0-9]{24,}|\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}/g;

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Addresses that belong to no one: a service's own, or an example. */
const NOBODYS = /(?:^|[@.])(?:noreply|no-reply)(?:[@.]|$)|@(?:users\.noreply\.github\.com|example\.(?:com|org|net)|localhost|local)$/i;

/**
 * What only this machine knows, read from it now: the user and home folder, the computer's name, the email and name
 * git signs with here (the repository's own and the person's global ones), and the computer's IPv4 addresses on its
 * networks (not loopback, link-local or the ranges kept for documentation, which examples use). Nothing of it is
 * written anywhere by this script.
 */
export function machineMarks({ cwd = process.cwd(), env = process.env } = {}) {
  const git = (...args) => { try { const run = spawnSync("git", ["config", ...args], { cwd, encoding: "utf8", windowsHide: true, timeout: 5000 }); return run.status === 0 ? run.stdout.trim() : ""; } catch { return ""; } };
  const both = (key) => [...new Set([git("--get", key), git("--global", "--get", key)].filter(Boolean))];
  let lan = [];
  try { lan = Object.values(networkInterfaces()).flat().filter((nic) => nic && !nic.internal && (nic.family === "IPv4" || nic.family === 4)).map((nic) => nic.address).filter((address) => address && !/^(?:127\.|169\.254\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/.test(address)); } catch { lan = []; }
  return { user: userInfo().username, home: homedir(), computer: String(env.COMPUTERNAME || hostname() || ""), emails: both("user.email"), names: both("user.name"), lan: [...new Set(lan)] };
}

/** The finders for a machine's own marks: each gives the kind of thing it finds, never the thing. */
function markFinders({ user, home, computer = "", emails = [], names = [], lan = [] }) {
  const finders = [];
  const homes = [...new Set([home, home?.replace(/\\/g, "/"), home?.replace(/\\/g, "\\\\"), home?.replace(/^[A-Za-z]:/, "")].filter((text) => text && text.length > 3 && text !== "/"))];
  // The home folder as the start of a path: a bare "/root" or "/home" is a word programs use anyway.
  for (const where of homes) finders.push({ what: "the build machine's home folder", find: new RegExp(`${escape(where)}(?=[\\\\/])`, "g") });
  if (user && user.length >= 2) finders.push({ what: "the builder's user folder", find: new RegExp(`(?:Users|home)[\\\\/]{1,2}${escape(user)}(?![A-Za-z0-9_.-])`, "gi") });
  // A user name is looked for by itself only when it could not be an ordinary word.
  const distinctive = (name) => typeof name === "string" && name.length >= 4 && !ORDINARY.has(name.toLowerCase()) && (/[^A-Za-z]/.test(name) || name.length >= 8);
  if (distinctive(user)) finders.push({ what: "the builder's user name", find: new RegExp(`(?<![A-Za-z0-9_.-])${escape(user)}(?![A-Za-z0-9.-])`, "g") });
  const machine = computer.trim();
  if (machine.length >= 4 && !ORDINARY.has(machine.toLowerCase()) && !/^(?:localhost|localdomain)$/i.test(machine)) {
    finders.push({ what: "the computer's name", find: new RegExp(`(?<![A-Za-z0-9_-])${escape(machine)}(?![A-Za-z0-9_-])`, "gi") });
  }
  for (const email of emails) if (email.includes("@") && !NOBODYS.test(email)) finders.push({ what: "the email git signs with here", find: new RegExp(escape(email), "gi") });
  for (const name of names) if (distinctive(name.replace(/\s+/g, "")) || /\s/.test(name.trim()) && name.trim().length >= 6) {
    if (!/\b(?:build|bot|integration|agent|ci)\b/i.test(name)) finders.push({ what: "the name git signs with here", find: new RegExp(`(?<![A-Za-z0-9_-])${escape(name.trim())}(?![A-Za-z0-9_-])`, "gi") });
  }
  for (const address of lan) finders.push({ what: "the computer's network address", find: new RegExp(`(?<![\\d.])${escape(address)}(?!\\d|\\.\\d)`, "g") });
  return finders;
}

/** Text with the strings a packager named on purpose (where testers' notes go) taken out before looking. */
const withoutAllowed = (text, allow) => allow.reduce((rest, allowed) => (allowed ? rest.split(allowed).join(" ") : rest), text);
function files(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

/**
 * @param {string} dir  a packaged release
 * @param {{ user?: string, home?: string, computer?: string, emails?: string[], names?: string[], lan?: string[], allow?: string[] }} [who]
 *   the build machine's marks (machineMarks() when not given; tests pass their own); `allow`: strings the packager put
 *   in on purpose, such as where testers' notes go
 * @returns {{ file: string, what: string, count: number }[]}  nothing when the release is clean
 */
export function scrubRelease(dir, who = undefined) {
  const { allow = [], ...marks } = who ?? {};
  const finders = markFinders(Object.keys(marks).length ? { user: userInfo().username, home: homedir(), ...marks } : machineMarks());
  const found = [];
  const note = (file, what, count = 1) => found.push({ file: relative(dir, file).split(sep).join("/"), what, count });
  for (const file of files(dir)) {
    const name = relative(dir, file);
    if (DATA_FILES.test(name) && !/\.env\.example$/i.test(name)) note(file, "a personal data file");
    if (BINARY.has(extname(file).toLowerCase()) || statSync(file).size > 64 * 1024 * 1024) continue;
    const text = readFileSync(file, "latin1");
    const looked = withoutAllowed(text, allow);
    for (const { what, find } of finders) { const hits = looked.match(find); if (hits) note(file, what, hits.length); }
    // Third-party packages carry their own example paths and source maps; machine marks are checked everywhere above.
    if (/(?:^|[\\/])node_modules[\\/]/.test(name)) continue;
    const anyHome = text.match(ANY_HOME);
    if (anyHome) note(file, `an absolute home-folder path (${anyHome[0].slice(0, 40)})`, anyHome.length);
    const keys = text.match(KEY_MATERIAL);
    if (keys) note(file, "key material", keys.length);
    if (file.endsWith(".map")) {
      try {
        const outside = (JSON.parse(text).sources ?? []).filter((source) => /^(?:\.\.[\\/]|[A-Za-z]:|[\\/])/.test(source));
        if (outside.length) note(file, `source map paths outside the repository (${outside[0].slice(0, 60)})`, outside.length);
      } catch { note(file, "an unreadable source map"); }
    }
  }
  return found;
}

/**
 * The repository's tracked files, looked through for this machine's own marks: its user and home folder, its name,
 * the email and name git signs with here, its network addresses, and key material.
 * @param {string} repo  a git checkout
 * @param {object} [who]  as for scrubRelease; machineMarks() when not given
 * @returns {{ file: string, what: string, count: number }[]}
 */
export function scrubTracked(repo, who = undefined) {
  const { allow = [], ...marks } = who ?? {};
  const finders = markFinders(Object.keys(marks).length ? { user: userInfo().username, home: homedir(), ...marks } : machineMarks({ cwd: repo }));
  const listed = spawnSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (listed.status !== 0) throw new Error("git ls-files failed in " + repo);
  const found = [];
  for (const name of listed.stdout.split("\0").filter(Boolean)) {
    if (DATA_FILES.test(name) && !/\.env\.example$/i.test(name)) found.push({ file: name, what: "a personal data file", count: 1 });
    if (BINARY.has(extname(name).toLowerCase())) continue;
    let text;
    try { const path = join(repo, name); if (statSync(path).size > 64 * 1024 * 1024) continue; text = withoutAllowed(readFileSync(path, "latin1"), allow); } catch { continue; }
    for (const { what, find } of finders) { const hits = text.match(find); if (hits) found.push({ file: name, what, count: hits.length }); }
    const anyHome = text.match(ANY_HOME);
    if (anyHome) found.push({ file: name, what: `an absolute home-folder path (${anyHome[0].slice(0, 40)})`, count: anyHome.length });
    const keys = text.match(KEY_MATERIAL);
    if (keys) found.push({ file: name, what: "key material", count: keys.length });
  }
  return found;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir || dir === "--help" || dir === "-h") { console.error("usage: node scripts/release-scrub.mjs <release-directory> | --tracked [<repository>]"); process.exit(dir ? 0 : 2); }
  const found = dir === "--tracked" ? scrubTracked(process.argv[3] ?? process.cwd()) : scrubRelease(dir);
  for (const entry of found) console.error(`FOUND  ${entry.file}: ${entry.what}${entry.count > 1 ? ` (${entry.count} places)` : ""}`);
  console.log(found.length ? `release-scrub: ${found.length} finding(s)` : "release-scrub: clean");
  process.exit(found.length ? 1 : 0);
}
