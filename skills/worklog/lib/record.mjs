import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findRepoRoot, repoInfo, commitsBetween, normalizePath } from "./repo.mjs";
import { projectFor } from "./config.mjs";
import { rawDir, localDate } from "./paths.mjs";
import { redact } from "./redact.mjs";

// A quoted or bare path argument.
const PATH_ARG = String.raw`(?:"([^"]*)"|'([^']*)'|([^\s&;|]+))`;
// git's global options before the subcommand: -C <dir>, -c <name=value>, flags.
const GIT_OPTS = String.raw`(?:\s+(?:-C\s+(?:"[^"]*"|'[^']*'|[^\s&;|]+)|-c\s+[^\s&;|]+|--?[\w-]+(?:=[^\s&;|]+)?))*`;

// [kind, pattern, stored text]. The text is fixed so no argument is ever kept.
const KINDS = [
  ["pr-create", /\bgh\s+pr\s+create\b/, "gh pr create"],
  ["pr-merge", /\bgh\s+pr\s+merge\b/, "gh pr merge"],
  ["push", new RegExp(String.raw`\bgit${GIT_OPTS}\s+push\b`), "git push"],
  ["publish", /\bnpm\s+publish\b/, "npm publish"],
  ["issue-create", /\bgh\s+issue\s+create\b/, "gh issue create"],
];

// Like the shell, expand a bare `~` or a leading `~/` to the home directory.
// `~\` is expanded on Windows only: a POSIX shell reads `~\x` as `~x`, a user
// name. `~user/...` and a `~` elsewhere in the path stay as they are.
function expandHome(target) {
  if (target === "~") return os.homedir();
  if (target.startsWith("~/") || (process.platform === "win32" && target.startsWith("~\\"))) {
    return path.join(os.homedir(), target.slice(2));
  }
  return target;
}

// Returns the directory a command cd's into first, or null.
function cdTarget(command, cwd) {
  const m = /^\s*cd\s+(?:"([^"]*)"|'([^']*)'|([^\s&;|]+))\s*(?:&&|;|$)/.exec(command);
  if (!m) return null;
  const target = m[1] ?? m[2] ?? m[3];
  if (!target) return null;
  return path.resolve(cwd || process.cwd(), expandHome(target));
}

// Returns the directory a command works in: `git -C <dir>` (resolved against a
// leading cd, like the shell would), else the leading cd target, else null.
function commandDir(command, cwd) {
  const base = cdTarget(command, cwd);
  const m = new RegExp(String.raw`\bgit(?:\s+(?:-c\s+[^\s&;|]+|--?[\w-]+(?:=[^\s&;|]+)?))*?\s+-C\s+${PATH_ARG}`).exec(command);
  const target = m ? m[1] ?? m[2] ?? m[3] : null;
  if (!target) return base;
  return path.resolve(base || cwd || process.cwd(), expandHome(target));
}

function repoRootOf(p) {
  try {
    return findRepoRoot(p);
  } catch {
    return null;
  }
}

export function reposTouched(parsed) {
  const seen = new Map();
  const add = (root) => {
    if (root && !seen.has(normalizePath(root))) seen.set(normalizePath(root), root);
  };
  if (parsed.cwd) add(repoRootOf(parsed.cwd));
  for (const f of parsed.editedFiles ?? []) add(repoRootOf(path.resolve(parsed.cwd || ".", f)));
  for (const c of parsed.bashCommands ?? []) {
    const t = commandDir(c, parsed.cwd);
    if (t) add(repoRootOf(t));
  }
  return [...seen.values()];
}

export function milestones(commands, prLinks) {
  const out = [];
  for (const cmd of commands ?? []) {
    for (const [kind, re, text] of KINDS) {
      if (re.test(cmd)) out.push({ kind, text });
    }
  }
  for (const l of prLinks ?? []) {
    out.push({ kind: "pr", text: `PR #${l.number}`, url: l.url });
  }
  return out;
}

const rel = (root, file) => path.relative(root, file).split(path.sep).join("/");

export function buildRecords(parsed, sessionId, cfg, nowIso, opts = {}) {
  const cwdRoot = parsed.cwd ? repoRootOf(parsed.cwd) : null;
  const entries = new Map(); // normalized root -> entry
  const entryFor = (root) => {
    const key = normalizePath(root);
    let e = entries.get(key);
    if (!e) {
      const info = repoInfo(root, opts);
      e = {
        id: info.id,
        name: info.name,
        root,
        branch: info.branch,
        files: [],
        commits: commitsBetween(root, parsed.start, parsed.end, opts),
        milestones: [],
      };
      entries.set(key, e);
    }
    return e;
  };

  for (const root of reposTouched(parsed)) entryFor(root);

  for (const f of parsed.editedFiles ?? []) {
    const abs = path.resolve(parsed.cwd || ".", f);
    const root = repoRootOf(abs);
    if (!root) continue;
    const r = rel(root, abs);
    const e = entryFor(root);
    if (!e.files.includes(r)) e.files.push(r);
  }

  const fallback = cwdRoot ? entryFor(cwdRoot) : [...entries.values()][0];

  for (const cmd of parsed.bashCommands ?? []) {
    const ms = milestones([cmd], []);
    if (!ms.length) continue;
    const t = commandDir(cmd, parsed.cwd);
    const root = t ? repoRootOf(t) : null;
    const e = root ? entryFor(root) : fallback;
    if (e) e.milestones.push(...ms);
  }

  const seenUrls = new Set();
  for (const l of parsed.prLinks ?? []) {
    if (seenUrls.has(l.url)) continue;
    seenUrls.add(l.url);
    const want = String(l.repo ?? "").toLowerCase();
    const match = want
      ? [...entries.values()].find((e) => e.id.toLowerCase().endsWith("/" + want))
      : null;
    const e = match || fallback;
    if (e) e.milestones.push(...milestones([], [l]));
  }

  const capturePrompts = cfg.capturePrompts !== false;
  const byProject = new Map();
  for (const e of entries.values()) {
    const project = projectFor(cfg, e.id, e.name);
    if (!byProject.has(project)) {
      byProject.set(project, {
        v: 1,
        project,
        sessionId,
        title: capturePrompts ? redact(parsed.title ?? "") : "",
        start: parsed.start ?? null,
        end: parsed.end ?? null,
        prompts: capturePrompts ? (parsed.prompts ?? []).map(redact) : [],
        repos: [],
      });
    }
    byProject.get(project).repos.push(e);
  }
  return [...byProject.values()];
}

export function recordDate(parsed, nowIso) {
  return localDate(new Date(parsed.end || nowIso));
}

// True when any record holds a prompt, an edited file, a commit or a milestone.
export function hasWork(records) {
  return records.some(
    (r) =>
      r.prompts?.length > 0 ||
      r.repos?.some((e) => e.files?.length > 0 || e.commits?.length > 0 || e.milestones?.length > 0),
  );
}

// `part` names a later segment of a resumed session: <sessionId>-<part>.json.
export function writeRecords(root, records, dateStr, { part = "" } = {}) {
  const written = [];
  for (const rec of records) {
    const dir = rawDir(root, rec.project, dateStr);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, part ? `${rec.sessionId}-${part}.json` : `${rec.sessionId}.json`);
    fs.writeFileSync(file, JSON.stringify(rec, null, 2) + "\n");
    written.push(file);
  }
  return written;
}
