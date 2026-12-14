import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  reposTouched,
  milestones,
  buildRecords,
  writeRecords,
  hasWork,
} from "../skills/worklog/lib/record.mjs";
import { redact } from "../skills/worklog/lib/redact.mjs";
import { normalizePath } from "../skills/worklog/lib/repo.mjs";

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "worklog-"));
}
function git(cwd, ...args) {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, stdio: ["ignore", "pipe", "ignore"] },
  );
}
function makeRepo(remote) {
  const repo = fs.realpathSync(tmp());
  git(repo, "init", "-q");
  if (remote) git(repo, "remote", "add", "origin", remote);
  return repo;
}

test("milestones detects commands and pr-links", () => {
  const out = milestones(
    [
      "gh pr create --title x",
      "npm test && git push origin main",
      "gh pr merge 5 --squash",
      "npm publish",
      "gh issue create -t y",
      "ls -la",
    ],
    [{ number: 6, url: "https://github.com/o/r/pull/6", repo: "o/r" }],
  );
  assert.deepEqual(
    out.map((m) => m.kind),
    ["pr-create", "push", "pr-merge", "publish", "issue-create", "pr"],
  );
  assert.equal(out[5].url, "https://github.com/o/r/pull/6");
});

test("milestones never contain command arguments", () => {
  const out = milestones(
    ["git push https://u:SECRET@github.com/a/b.git main", "npm publish --otp 123456"],
    [],
  );
  assert.deepEqual(out, [
    { kind: "push", text: "git push" },
    { kind: "publish", text: "npm publish" },
  ]);
  const json = JSON.stringify(out);
  assert.equal(json.includes("SECRET"), false);
  assert.equal(json.includes("123456"), false);
});

test("milestones sees git push after git's global options", () => {
  assert.deepEqual(milestones(["git -C ../api push"], []), [{ kind: "push", text: "git push" }]);
  assert.deepEqual(milestones(["git -c user.email=a@b push origin main"], []), [
    { kind: "push", text: "git push" },
  ]);
  assert.deepEqual(milestones(['git --no-pager -C "my dir" push -u origin x'], []), [
    { kind: "push", text: "git push" },
  ]);
  assert.deepEqual(milestones(["git -C ../api status", "git log --grep push"], []), []);
});

test("reposTouched covers cwd, edited files and cd targets", () => {
  const a = makeRepo();
  const b = makeRepo();
  const c = makeRepo();
  fs.mkdirSync(path.join(b, "my dir"));
  const parsed = {
    cwd: a,
    editedFiles: [path.join(b, "x.js")],
    bashCommands: [`cd "${path.join(c)}" && ls`, "cd . ; ls"],
    prLinks: [],
  };
  const roots = reposTouched(parsed).map(normalizePath).sort();
  assert.deepEqual(roots, [a, b, c].map(normalizePath).sort());
});

test("reposTouched resolves relative cd and quoted paths with spaces", () => {
  const a = makeRepo();
  const sub = path.join(a, "my dir");
  fs.mkdirSync(sub);
  const parsed = { cwd: sub, editedFiles: [], bashCommands: ['cd "../my dir" && ls'], prLinks: [] };
  assert.deepEqual(reposTouched(parsed).map(normalizePath), [normalizePath(a)]);
});

test("reposTouched includes the repo named by git -C", () => {
  const a = makeRepo();
  const b = makeRepo();
  const c = makeRepo();
  const sub = path.join(c, "my dir");
  fs.mkdirSync(sub);
  const parsed = {
    cwd: a,
    editedFiles: [],
    bashCommands: [`git -C ${path.relative(a, b)} push`, `cd "${c}" && git -C "my dir" push`],
    prLinks: [],
  };
  const roots = reposTouched(parsed).map(normalizePath).sort();
  assert.deepEqual(roots, [a, b, c].map(normalizePath).sort());
});

test("reposTouched is empty outside repos", () => {
  const out = tmp();
  assert.deepEqual(reposTouched({ cwd: out, editedFiles: [], bashCommands: [], prLinks: [] }), []);
});

test("buildRecords splits two repos into two projects", () => {
  const a = makeRepo("git@github.com:Own/alpha.git");
  const b = makeRepo("git@github.com:Own/beta.git");
  const cfg = {
    version: 1,
    capturePrompts: true,
    projects: { "github.com/own/alpha": "p1", "github.com/own/beta": "p2" },
  };
  const parsed = {
    title: "T",
    start: "2026-12-01T09:00:00.000Z",
    end: "2026-12-01T10:00:00.000Z",
    cwd: a,
    prompts: ["do it"],
    editedFiles: [path.join(a, "src", "a.js"), path.join(b, "lib", "b.js")],
    bashCommands: [`cd ${b} && gh pr create --title x`],
    prLinks: [{ number: 3, url: "https://github.com/own/beta/pull/3", repo: "Own/Beta" }],
  };
  const recs = buildRecords(parsed, "sess1", cfg, "2026-12-01T10:00:00.000Z");
  assert.equal(recs.length, 2);
  const r1 = recs.find((r) => r.project === "p1");
  const r2 = recs.find((r) => r.project === "p2");
  assert.deepEqual(r1.repos[0].files, ["src/a.js"]);
  assert.deepEqual(r2.repos[0].files, ["lib/b.js"]);
  assert.deepEqual(r1.repos[0].milestones, []);
  assert.deepEqual(
    r2.repos[0].milestones.map((m) => m.kind),
    ["pr-create", "pr"],
  );
  for (const r of recs) {
    assert.equal(r.sessionId, "sess1");
    assert.equal(r.v, 1);
    assert.deepEqual(r.prompts, ["do it"]);
    assert.equal(r.title, "T");
  }
  assert.equal(JSON.stringify(recs).includes("--title"), false);
});

test("buildRecords files a git -C push under the -C repo", () => {
  const a = makeRepo("git@github.com:Own/alpha.git");
  const b = makeRepo("git@github.com:Own/beta.git");
  const cfg = {
    version: 1,
    capturePrompts: true,
    projects: { "github.com/own/alpha": "p1", "github.com/own/beta": "p2" },
  };
  const parsed = {
    title: "T",
    start: "2026-12-01T09:00:00.000Z",
    end: "2026-12-01T10:00:00.000Z",
    cwd: a,
    prompts: [],
    editedFiles: [],
    bashCommands: [`git -C "${b}" push origin main`],
    prLinks: [],
  };
  const recs = buildRecords(parsed, "s", cfg, "2026-12-01T10:00:00.000Z");
  const r1 = recs.find((r) => r.project === "p1");
  const r2 = recs.find((r) => r.project === "p2");
  assert.deepEqual(r1.repos[0].milestones, []);
  assert.deepEqual(r2.repos[0].milestones, [{ kind: "push", text: "git push" }]);
});

// A temp repo under the home directory, addressed as ~/<name> the way a shell
// would after expanding the tilde.
function makeHomeRepo() {
  const home = os.homedir();
  const repo = fs.mkdtempSync(path.join(home, "aw-target-"));
  try {
    git(repo, "init", "-q");
    git(repo, "remote", "add", "origin", "git@github.com:me/target.git");
  } catch (error) {
    fs.rmSync(repo, { recursive: true, force: true });
    throw error;
  }
  const tilde = "~/" + path.relative(home, repo).split(path.sep).join("/");
  return { repo, tilde, cleanup: () => fs.rmSync(repo, { recursive: true, force: true }) };
}

function homeRepoSession(other, command) {
  return {
    title: "T",
    start: "2026-12-01T09:00:00.000Z",
    end: "2026-12-01T10:00:00.000Z",
    cwd: other,
    prompts: [],
    editedFiles: [],
    bashCommands: [command],
    prLinks: [],
  };
}

test("cd ~/<repo> is resolved to the home repo, not a ~ folder in cwd", () => {
  const { repo, tilde, cleanup } = makeHomeRepo();
  const other = makeRepo("git@github.com:me/other.git");
  try {
    const parsed = homeRepoSession(other, `cd ${tilde} && git push`);
    const roots = reposTouched(parsed).map(normalizePath).sort();
    assert.deepEqual(roots, [other, repo].map(normalizePath).sort());
    const recs = buildRecords(parsed, "s", { version: 1, capturePrompts: true, projects: {} }, parsed.end);
    const entry = recs.flatMap((r) => r.repos).find((e) => normalizePath(e.root) === normalizePath(repo));
    assert.ok(entry, "the home repo is recorded");
    assert.deepEqual(entry.milestones, [{ kind: "push", text: "git push" }]);
  } finally {
    cleanup();
  }
});

test("git -C ~/<repo> is resolved to the home repo, not a ~ folder in cwd", () => {
  const { repo, tilde, cleanup } = makeHomeRepo();
  const other = makeRepo("git@github.com:me/other.git");
  try {
    const parsed = homeRepoSession(other, `git -C ${tilde} push`);
    const roots = reposTouched(parsed).map(normalizePath).sort();
    assert.deepEqual(roots, [other, repo].map(normalizePath).sort());
    const recs = buildRecords(parsed, "s", { version: 1, capturePrompts: true, projects: {} }, parsed.end);
    const entry = recs.flatMap((r) => r.repos).find((e) => normalizePath(e.root) === normalizePath(repo));
    assert.ok(entry, "the home repo is recorded");
    assert.deepEqual(entry.milestones, [{ kind: "push", text: "git push" }]);
  } finally {
    cleanup();
  }
});

test("buildRecords: no remote and no commits still gives a record", () => {
  const a = makeRepo();
  const parsed = {
    title: "",
    start: "2026-12-01T09:00:00.000Z",
    end: "2026-12-01T10:00:00.000Z",
    cwd: a,
    prompts: [],
    editedFiles: [],
    bashCommands: [],
    prLinks: [],
  };
  const recs = buildRecords(parsed, "s", { version: 1, capturePrompts: true, projects: {} }, "x");
  assert.equal(recs.length, 1);
  assert.equal(recs[0].repos[0].commits.length, 0);
  assert.equal(recs[0].project, path.basename(a).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, ""));
});

test("buildRecords dedupes pr-links by url and honours capturePrompts false", () => {
  const a = makeRepo();
  const link = { number: 1, url: "https://github.com/o/r/pull/1", repo: "o/r" };
  const parsed = {
    title: "Secret summary",
    start: null,
    end: null,
    cwd: a,
    prompts: ["secret"],
    editedFiles: [],
    bashCommands: [],
    prLinks: [link, link],
  };
  const [rec] = buildRecords(
    parsed,
    "s",
    { version: 1, capturePrompts: false, projects: {} },
    "2026-12-01T00:00:00.000Z",
  );
  assert.deepEqual(rec.prompts, []);
  assert.equal(rec.title, "");
  assert.equal(rec.repos[0].milestones.filter((m) => m.kind === "pr").length, 1);
});

test("writeRecords writes <root>/<project>/raw/<date>/<session>.json", () => {
  const root = tmp();
  const paths = writeRecords(
    root,
    [{ v: 1, project: "p1", sessionId: "abc", repos: [] }],
    "2026-12-01",
  );
  assert.equal(paths.length, 1);
  assert.equal(
    normalizePath(paths[0]),
    normalizePath(path.join(root, "p1", "raw", "2026-12-01", "abc.json")),
  );
  assert.equal(JSON.parse(fs.readFileSync(paths[0], "utf8")).sessionId, "abc");
});

test("writeRecords names a resumed segment <session>-<part>.json", () => {
  const root = tmp();
  const [file] = writeRecords(root, [{ v: 1, project: "p1", sessionId: "abc", repos: [] }], "2026-12-03", {
    part: "20261203T020000000Z",
  });
  assert.equal(path.basename(file), "abc-20261203T020000000Z.json");
});

test("hasWork is false for a record with no prompts, files, commits or milestones", () => {
  const empty = { prompts: [], repos: [{ files: [], commits: [], milestones: [] }] };
  assert.equal(hasWork([empty]), false);
  assert.equal(hasWork([{ ...empty, prompts: ["x"] }]), true);
  assert.equal(hasWork([{ prompts: [], repos: [{ files: [], commits: [{ hash: "a" }], milestones: [] }] }]), true);
  assert.equal(hasWork([{ prompts: [], repos: [{ files: [], commits: [], milestones: [{ kind: "push" }] }] }]), true);
});

// Fake secrets are built at run time so no token-shaped literal sits in the repo.
const fake = {
  ghp: "ghp_" + "aB3".repeat(12),
  gho: "gho_" + "Zx9".repeat(12),
  ghs: "ghs_" + "Qw7".repeat(12),
  pat: "github_pat_" + "11AB".repeat(6) + "_" + "cd34".repeat(14),
  sk: "sk-" + "proj-" + "Ab1".repeat(16),
  akia: "AKIA" + "ABCD2345EFGH6789",
  asia: "ASIA" + "QWERTYUIOPASDFGH",
  glpat: "glpat-" + "AbCdEf1234".repeat(2),
  urlPass: "https://me:" + "hunter2pass" + "@git.example.com/x.git",
  slack: "xoxb-" + "1234567890-" + "abcDEF123456",
  bearer: "Bearer " + "eyJhbGciOi.payload.sig",
  hex: "0123456789abcdef".repeat(2),
  b64: "QUJD" + "ZGVm".repeat(6) + "MTIz" + "Xy9=",
};

test("redact replaces token-shaped strings", () => {
  for (const [kind, secret] of Object.entries(fake)) {
    const out = redact(`use ${secret} now`);
    assert.ok(!out.includes(secret.replace(/^Bearer /, "")), `${kind}: ${out}`);
    assert.match(out, /\[redacted\]/, kind);
    assert.ok(out.startsWith("use ") && out.endsWith(" now"), `${kind}: ${out}`);
  }
  assert.equal(redact(`token ${fake.ghp}`), "token [redacted]");
  assert.equal(redact(`clone ${fake.urlPass}`), "clone https://me:[redacted]@git.example.com/x.git");
  assert.equal(redact(`curl -H "Authorization: ${fake.bearer}"`), 'curl -H "Authorization: Bearer [redacted]"');
});

test("redact leaves ordinary prompt text alone", () => {
  for (const s of [
    "로그인 버그를 고쳐줘",
    "fix the flaky cart test in shop-web",
    "look at C:/Users/someone/Desktop/PersonalProject/claude-worklog/skills/worklog/lib/index.mjs",
    "rename my-very-long-kebab-case-project-name-for-2026",
    "commit abc1234 broke the build",
    "ask the skeptic about sk-learn",
    "git clone git@github.com:owner/repo.git",
    "ssh me@host",
  ]) {
    assert.equal(redact(s), s);
  }
});

test("buildRecords redacts the stored title and prompts", () => {
  const a = makeRepo();
  const parsed = {
    title: `Rotate ${fake.ghp}`,
    start: "2026-12-01T09:00:00.000Z",
    end: "2026-12-01T10:00:00.000Z",
    cwd: a,
    prompts: [`set AWS key ${fake.akia}`, "plain prompt"],
    editedFiles: [],
    bashCommands: [],
    prLinks: [],
  };
  const [rec] = buildRecords(parsed, "s", { version: 1, capturePrompts: true, projects: {} }, "x");
  assert.equal(rec.title, "Rotate [redacted]");
  assert.deepEqual(rec.prompts, ["set AWS key [redacted]", "plain prompt"]);
  const root = tmp();
  const [file] = writeRecords(root, [rec], "2026-12-01");
  const text = fs.readFileSync(file, "utf8");
  assert.ok(!text.includes(fake.ghp) && !text.includes(fake.akia));
});
