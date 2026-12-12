# auto-worklog

A Claude Code plugin that documents your work automatically. When a session ends, it reads the session transcript and leaves a local record behind, the records are organised into one log per project per day (grouped by task and by repo), and when you start a new session in a git repo you get a short index of recent work. Claude opens a full log entry only if your request continues one of those tasks, so no logs are read for unrelated work, and the index is at most 12 lines. The plugin itself makes no network calls and keeps everything in local files. Note that the session-start index lines, and any log content Claude reads, become part of your conversation with Claude, as any file Claude reads does.

## How it works

1. **Record (automatic).** When a session ends, a `SessionEnd` hook reads the session transcript file and writes one small JSON record per project under `~/.claude-worklog`. No model is involved.
2. **Index (automatic).** When a session starts inside a git repo, a `SessionStart` hook prints at most 12 lines about the current project. It prints nothing outside a git repo or when there is no history. Example:

   ```
   [worklog] Recent work in project "shop" (* = this repo):
   Log folder: ~/.claude-worklog/shop (details for a task are in <date>.md there)
   - 2026-11-30 · Checkout retry on payment timeout · shop-api*, shop-web
   - (unorganised) 2026-12-01 09:14 · fix the flaky cart test · shop-web
   Open at end of 2026-11-30: PR #43 waiting for review
   If the user's request continues or resembles one of these tasks, read the matching section with the worklog skill before starting. Otherwise ignore this.
   ```

3. **Organise (lazy).** Claude turns raw records into the daily log only when you ask (`/worklog`, "write today's log") or when a related task's log has to be read. Unrelated requests are never delayed.

## Does it help? (eval results)

The [`evals/`](evals/README.md) suite runs the same requests with and without the plugin. It uses `claude plugin eval`, with 3 runs per case. Every case starts from a small repo whose only commit says "refund: change rounding" and a one-day work log for it. The plugin's score is the share of graders passed: exact answers, LLM-judged answers, and tool-call checks.

| Case | With auto-worklog | Without | Turns (avg) |
|---|---|---|---|
| "What was left to do yesterday?" | 1.00 (3/3 correct) | 0.22 (0/3 correct) | 3.0 vs 6.3 |
| "Why did I switch to banker's rounding?" | 1.00 (3/3 give the recorded reason) | 0.33 (0/3) | 6.3 vs 5.3 |
| Unrelated task (edit the README) | 1.00, log never opened | 1.00 | 5.0 vs 6.3 |

Without the plugin, Claude could only guess from the code. With it, it named yesterday's open items in half the turns. It also gave the reason recorded in the log, and said where it came from. On unrelated work it neither read the log nor used the skill.

This is a small, controlled suite, so treat it as a sanity check, not a benchmark. Run it yourself with `claude plugin eval . --scaffold --trust-plugin --allow-tools Edit Write`.

## Install

```
/plugin marketplace add seuthootDev/auto-worklog
/plugin install auto-worklog@auto-worklog
```

Then restart Claude Code. It works with no configuration. It needs Node 18 or newer and `git`, and runs on Windows, macOS and Linux.

## Usage

- `/worklog` organises today's records for the current project and shows the log. `/worklog 2026-11-30` does the same for another day, and `/worklog all` covers every project. Run outside a git repo, `/worklog` covers all projects.
- Plain requests work too: "what did I do yesterday", "what's left on this project", "write today's log", "put repo X in project Y".

## Projects that span several repos

A repo is identified by its normalised `origin` URL (or its path when it has no remote), so moving or re-cloning it keeps its history. By default a repo is its own project, named after the repo. To group repos, say "put terminal-shields in the terminal-brand project". The mapping is saved in `config.json` and applies to future records. A session that touches repos in different projects is split per project, each getting only its own files, commits and commands.

## Privacy

This plugin reads your session data, so here is exactly what it does.

- The `SessionEnd` hook **reads the session transcript file** (streamed line by line).
- It stores:
  - the session start and end times;
  - the session title (an AI-generated summary of the session; not stored with the opt-out below);
  - the first line of each of your prompts (up to 200 characters, at most 30 per session; not stored with the opt-out below). Token-shaped strings in prompt lines and titles (GitHub, `sk-`, AWS, GitLab and Slack tokens, `Bearer` values, passwords in URLs, long hex or base64 runs) are replaced with `[redacted]` before writing; this is a best-effort filter, not a guarantee;
  - for each repo: the origin URL as its id, the repo name, the local path and the branch;
  - the files edited or written by Claude's tools, as repo-relative paths;
  - commits in the session time window reachable from local branches or the checked-out commit,
    with short hash and subject (read with local `git`; remote-only commits are excluded);
  - milestone command names only (`gh pr create`, `gh pr merge`, `git push`, `npm publish`, `gh issue create`), never their arguments;
  - PR numbers and URLs.
- It records other repos the session touched, split per project.
- Everything is written locally under `~/.claude-worklog`. The plugin makes no network calls and sends no telemetry. The only programs it runs are `git`. However, the session-start index lines, and any log content Claude reads, become part of your conversation with Claude, as any file Claude reads does.
- Opt out of prompt capture by setting `"capturePrompts": false` in `~/.claude-worklog/config.json`. With the opt-out, no prompt text or session title is stored; records keep files, commits, PR links and command names. The opt-out only affects records written after you set it: records already written keep their prompt lines and titles until you delete them.
- Retention: organised raw records (`raw/.done/`) and session state files (`.state/`) are deleted after 30 days. Unorganised records and the organised logs are kept until you delete them.

## Configuration

- `CLAUDE_WORKLOG_DIR` environment variable: store data somewhere other than `~/.claude-worklog`.
- `~/.claude-worklog/config.json`: `"capturePrompts": false` disables prompt capture. The repo to project mapping lives here too.

Layout:

```
~/.claude-worklog/
├─ config.json
├─ errors.log
├─ .state/<id>.json             last recorded point of each session, so a resumed
│                               session records only new work (deleted after 30 days)
└─ <project>/
   ├─ index.md                  one line per task, newest first
   ├─ 2026-11-30.md             organised log for that day
   └─ raw/
      ├─ 2026-11-30/<id>.json   raw records not yet organised
      └─ .done/2026-11-29/      organised raw records (deleted after 30 days)
```

## Uninstall

```
/plugin uninstall auto-worklog@auto-worklog
```

To delete all recorded data, remove the `~/.claude-worklog` folder (or the folder `CLAUDE_WORKLOG_DIR` points to).

## Contributing

Contributions are always welcome: bug reports, ideas and pull requests alike. For code changes, please make sure `npm test` passes.

## License

MIT
