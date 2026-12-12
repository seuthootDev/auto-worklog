import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export function normalizePath(p) {
  let s = String(p).split(String.fromCharCode(92)).join("/");
  if (s.length > 1) s = s.replace(/\/+$/, "");
  if (process.platform === "win32") s = s.toLowerCase();
  return s;
}

function clean(hostAndPath) {
  const s = hostAndPath
    .replace(/\.git\/*$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  return /^[^/]+\/.+/.test(s) ? s : null;
}

export function normalizeRemote(url) {
  if (typeof url !== "string") return null;
  const u = url.trim();
  if (!u) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) {
    try {
      const parsed = new URL(u);
      if (!parsed.hostname) return null;
      return clean(parsed.hostname + parsed.pathname);
    } catch {
      return null;
    }
  }
  const m = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)\/?(.+)$/.exec(u);
  if (m) return clean(`${m[1]}/${m[2]}`);
  return null;
}

export function findRepoRoot(startPath) {
  let dir = path.resolve(startPath);
  try {
    if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
  } catch {
    dir = path.dirname(dir);
  }
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function git(root, args, opts = {}) {
  const o = { cwd: root, timeout: 1500, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" };
  if (opts.env) o.env = opts.env;
  return execFileSync("git", args, o);
}

export function repoInfo(root, opts = {}) {
  let remote = null;
  try {
    remote = git(root, ["config", "--get", "remote.origin.url"], opts).trim();
  } catch {}
  const norm = remote ? normalizeRemote(remote) : null;
  let branch = "";
  try {
    branch = git(root, ["symbolic-ref", "--short", "-q", "HEAD"], opts).trim();
  } catch {}
  return {
    id: norm || normalizePath(root),
    name: norm ? norm.split("/").pop() : path.basename(path.resolve(root)),
    root,
    branch,
  };
}

export function commitsBetween(root, startIso, endIso, opts = {}) {
  try {
    const out = git(
      root,
      // --branches, not --all: walk every local branch (a session may end on
      // another one) without pulling in remote-tracking branches.
      ["log", "--branches", `--since=${startIso}`, `--until=${endIso}`, "--format=%h%x09%s"],
      opts,
    );
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const i = line.indexOf("\t");
        return { hash: line.slice(0, i), subject: line.slice(i + 1) };
      });
  } catch {
    return [];
  }
}
