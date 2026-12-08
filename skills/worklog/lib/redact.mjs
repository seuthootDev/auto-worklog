// Replaces token-shaped strings in stored prompt lines and titles with [redacted].
// Specific token formats first, then long hex and base64-like runs.

const MARK = "[redacted]";
const B = "(?<![A-Za-z0-9_-])"; // start of a token, not mid-word

const PATTERNS = [
  [new RegExp(`${B}gh[pousr]_[A-Za-z0-9]{20,}`, "g"), MARK], // GitHub tokens
  [new RegExp(`${B}github_pat_[A-Za-z0-9_]{20,}`, "g"), MARK], // GitHub fine-grained PAT
  [new RegExp(`${B}sk-[A-Za-z0-9_-]{16,}`, "g"), MARK], // OpenAI / Anthropic style keys
  [new RegExp(`${B}A(?:K|S)IA[0-9A-Z]{16}(?![0-9A-Z])`, "g"), MARK], // AWS access key id
  [new RegExp(`${B}glpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])`, "g"), MARK], // GitLab personal access token
  [/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+):[^/\s@]+@/g, `$1:${MARK}@`], // password in URL
  [new RegExp(`${B}xox[abpr]-[A-Za-z0-9-]{10,}`, "g"), MARK], // Slack tokens
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${MARK}`], // Authorization: Bearer <token>
  [/(?<![0-9A-Za-z])[0-9a-fA-F]{32,}(?![0-9A-Za-z])/g, MARK], // long hex
];

// Long base64 / base64url runs: only when they mix digits, upper- and lower-case
// letters, so long kebab-case names and paths are left alone.
const B64 = /(?<![A-Za-z0-9+_-])[A-Za-z0-9+_-]{32,}={0,2}/g;
const looksRandom = (s) => /[0-9]/.test(s) && /[A-Z]/.test(s) && /[a-z]/.test(s);

export function redact(text) {
  let s = String(text ?? "");
  for (const [re, to] of PATTERNS) s = s.replace(re, to);
  return s.replace(B64, (m) => (looksRandom(m) ? MARK : m));
}
