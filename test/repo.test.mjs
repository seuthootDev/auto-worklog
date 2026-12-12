import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  normalizePath,
  normalizeRemote,
  findRepoRoot,
  repoInfo,
  commitsBetween,
} from "../skills/worklog/lib/repo.mjs";

let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}
const gitSkip = hasGit ? false : "git is not available";
const win = process.platform === "win32";

function noGitEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toLowerCase() === "path") delete env[k];
  env.PATH = "";
  return env;
}
function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "worklog-"));
}
function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

test("normalizeRemote handles scp, https and ssh urls", () => {
  assert.equal(normalizeRemote("git@github.com:Owner/Repo.git"), "github.com/owner/repo");
  assert.equal(normalizeRemote("https://github.com/Owner/Repo"), "github.com/owner/repo");
  assert.equal(normalizeRemote("ssh://git@host:22/a/b.git"), "host/a/b");
});

test("normalizeRemote returns null for unparseable input", () => {
  assert.equal(normalizeRemote(""), null);
  assert.equal(normalizeRemote("nonsense"), null);
  assert.equal(normalizeRemote(undefined), null);
});

test("normalizePath uses forward slashes and drops trailing slash", () => {
  assert.equal(normalizePath("/a/b/"), "/a/b");
});

test("normalizePath lower-cases on win32", { skip: !win && "win32 only" }, () => {
  const bs = String.fromCharCode(92);
  assert.equal(normalizePath(["C:", "Users", "X", "Repo", ""].join(bs)), "c:/users/x/repo");
});

test("findRepoRoot finds the root from a file and null outside", { skip: gitSkip }, () => {
  const repo = tmp();
  git(repo, "init", "-q");
  fs.mkdirSync(path.join(repo, "src"));
  const file = path.join(repo, "src", "a.js");
  fs.writeFileSync(file, "x");
  assert.equal(normalizePath(findRepoRoot(file)), normalizePath(repo));
  assert.equal(normalizePath(findRepoRoot(path.join(repo, "src"))), normalizePath(repo));
  const outside = tmp();
  assert.equal(findRepoRoot(outside), null);
});

test("findRepoRoot accepts a .git file (worktree style)", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, ".git"), "gitdir: elsewhere\n");
  fs.mkdirSync(path.join(dir, "sub"));
  assert.equal(normalizePath(findRepoRoot(path.join(dir, "sub"))), normalizePath(dir));
});

test("repoInfo on a fresh repo without remote", { skip: gitSkip }, () => {
  const repo = tmp();
  git(repo, "init", "-q");
  const info = repoInfo(repo);
  assert.equal(info.id, normalizePath(repo));
  assert.equal(info.name, path.basename(repo));
  assert.equal(typeof info.branch, "string");
});

test("repoInfo uses the origin remote", { skip: gitSkip }, () => {
  const repo = tmp();
  git(repo, "init", "-q");
  git(repo, "remote", "add", "origin", "git@github.com:Owner/Repo.git");
  const info = repoInfo(repo);
  assert.equal(info.id, "github.com/owner/repo");
  assert.equal(info.name, "repo");
});

test("repoInfo does not throw for a non-repo", () => {
  const dir = tmp();
  const info = repoInfo(dir, { env: noGitEnv() });
  assert.equal(info.branch, "");
  assert.equal(info.id, normalizePath(dir));
});

test("commitsBetween returns commits inside the window", { skip: gitSkip }, () => {
  const repo = tmp();
  git(repo, "init", "-q");
  fs.writeFileSync(path.join(repo, "f"), "1");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "hello world");
  const start = new Date(Date.now() - 60000).toISOString();
  const end = new Date(Date.now() + 60000).toISOString();
  const out = commitsBetween(repo, start, end);
  assert.equal(out.length, 1);
  assert.equal(out[0].subject, "hello world");
  assert.match(out[0].hash, /^[0-9a-f]+$/);
  const old = commitsBetween(repo, "2000-01-01T00:00:00Z", "2000-01-02T00:00:00Z");
  assert.deepEqual(old, []);
});

test("commitsBetween returns [] when git is not in PATH", { skip: gitSkip }, () => {
  const dir = tmp();
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "f"), "1");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "x");
  const out = commitsBetween(dir, "2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z", {
    env: noGitEnv(),
  });
  assert.deepEqual(out, []);
});

test("commitsBetween walks local branches once and ignores remote-only commits", { skip: gitSkip }, (t) => {
  const repo = tmp();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  git(repo, "init", "-q", "-b", "initial");
  git(repo, "commit", "-qm", "shared base", "--allow-empty");
  git(repo, "checkout", "-qb", "feature");
  git(repo, "commit", "-qm", "feature work", "--allow-empty");
  git(repo, "checkout", "-qb", "remote-fixture", "initial");
  git(repo, "commit", "-qm", "remote-only work", "--allow-empty");
  const remote = git(repo, "rev-parse", "HEAD").toString().trim();
  git(repo, "update-ref", "refs/remotes/origin/remote-fixture", remote);
  git(repo, "checkout", "-q", "initial");
  git(repo, "branch", "-D", "remote-fixture");

  const start = new Date(Date.now() - 60000).toISOString();
  const end = new Date(Date.now() + 60000).toISOString();
  const subjects = commitsBetween(repo, start, end).map(({ subject }) => subject);
  assert.deepEqual(subjects.sort(), ["feature work", "shared base"]);
});

test("commitsBetween still includes the checked-out detached commit", { skip: gitSkip }, (t) => {
  const repo = tmp();
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  git(repo, "init", "-q");
  git(repo, "commit", "-qm", "base", "--allow-empty");
  git(repo, "checkout", "-q", "--detach");
  git(repo, "commit", "-qm", "detached work", "--allow-empty");

  const start = new Date(Date.now() - 60000).toISOString();
  const end = new Date(Date.now() + 60000).toISOString();
  const subjects = commitsBetween(repo, start, end).map(({ subject }) => subject);
  assert.deepEqual(subjects.sort(), ["base", "detached work"]);
});
