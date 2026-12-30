// The programs `risa hotfix` starts or reads, stubbed over a project's copy of the tool, for
// commands/arms-hotfix.test.mjs. Each stub logs what it was given to STUB_LOG.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The lines every script stub logs: its file, arguments, folder, variables, CDPATH, PATH. */
const SHELL_LINES = `stub_lines() {
  printf 'file %s\\n' "$0"
  for a in "$@"; do printf 'arg %s\\n' "$a"; done
  printf 'pwd %s\\n' "$(pwd -P)"
  env | grep -E '^(RISA_[A-Za-z0-9_]*|TRUNK)=' | LC_ALL=C sort | sed 's/^/env /'
  if [[ -n \${CDPATH+x} ]]; then echo 'cdpath set'; else echo 'cdpath unset'; fi
  if [[ $PATH == "$STUB_PATH" ]]; then echo 'path same'
  elif [[ $PATH == *":$STUB_PATH" ]]; then echo "path first \${PATH%":$STUB_PATH"}"
  else echo 'path other'; fi
}`;
const script = (body: string) =>
  `#!/usr/bin/env bash\n${SHELL_LINES}\nstub_lines "$@" >> "$STUB_LOG"\n${body}\n`;

/** commands/new.sh: the hotfix's folder in the main checkout's .loops with its `.git` file, nothing else; STUB_NEW: exits with it. */
const NEW_SH = script(`main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
[[ -z \${STUB_NEW:-} ]] || exit "$STUB_NEW"
mkdir -p "$main/.loops/hotfix-$2"
echo "gitdir: $main/.git" > "$main/.loops/hotfix-$2/.git"`);
const SESSION_SH = script(
  `if [[ -n \${STUB_SESSION:-} ]]; then echo "session stub: no start" >&2; exit "$STUB_SESSION"; fi
if [[ -n \${STUB_REOPENED:-} ]]; then sed -i.bak "s/Fix it/$STUB_REOPENED/" "$STUB_SESSIONS"; fi`,
);
const PROMPT_SH = script(`echo "prompt $*"`);

/** The lines a Node stub logs, as SHELL_LINES's. */
const NODE_LINES = `const env = process.env;
const lines = [\`file \${process.argv[1]}\`, ...process.argv.slice(2).map((a) => \`arg \${a}\`), \`pwd \${process.cwd()}\`];
for (const k of Object.keys(env).filter((k) => /^RISA_/.test(k) || k === "TRUNK").sort()) lines.push(\`env \${k}=\${env[k]}\`);
lines.push(env.CDPATH === undefined ? "cdpath unset" : "cdpath set");
const p = env.PATH ?? "", base = env.STUB_PATH ?? "";
lines.push(p === base ? "path same" : p.endsWith(\`:\${base}\`) ? \`path first \${p.slice(0, -base.length - 1)}\` : "path other");
fs.appendFileSync(env.STUB_LOG, \`\${lines.join("\\n")}\\n\`);`;

/**
 * The backlog command: show answers ID's item with STUB_ITEM's status (open: triaged; done: ready;
 * claimed, mine: in progress with hotfix-other's, or hotfix-x's, claim note; fail: exit 1), add
 * answers STUB_ADD's way (added SAM-90; queued f3; fail; no-row: fail with a --prd, else added), list (--json --notes) answers STUB_LIST's
 * way, each row in progress unless named (filed: SAM-90 with hotfix-x's claim note beside another
 * item; older: filed's after a ready SAM-5 carrying the note; past: the ready SAM-5 and a landed
 * SAM-6 carrying it, beside the other; two: filed's and an in-progress SAM-8 carrying it; none: only
 * the other item),
 * set succeeds, or exits with STUB_SET.
 */
const BACKLOG_STUB = `import * as fs from "node:fs";
${NODE_LINES}
const [cmd, id] = process.argv.slice(2);
if (cmd === "set" && env.STUB_SET) process.exit(Number(env.STUB_SET));
const how = env.STUB_ITEM ?? "open";
if (cmd === "show") {
  if (how === "fail") { console.error("backlog stub: no such item"); process.exit(1); }
  const status = { open: "triaged", done: "ready", claimed: "in-progress", mine: "in-progress" }[how];
  const notes = { claimed: "- Hotfix hotfix-other opened by agent\\n", mine: "- Hotfix hotfix-x opened by agent\\n" }[how] ?? "- Seen on the export page\\n";
  process.stdout.write(\`\${id} · bug · Widget export drops the last row\\n  status: \${status}\\n  prd: fixes-urgent\\n\\n\${notes}\`);
} else if (cmd === "list") {
  const row = (id, status, who) => ({ id, prd: "fixes-urgent", status, notes: \`- Hotfix \${who} opened by agent\` });
  const other = row("SAM-12", "in-progress", "hotfix-other");
  // With no topic, as one filed where the project has no fixes-urgent row: only a list of every topic has it (RISA-4901).
  const filed = { ...row("SAM-90", "in-progress", "hotfix-x"), prd: null };
  const ready = row("SAM-5", "ready", "hotfix-x");
  const landed = row("SAM-6", "landed", "hotfix-x");
  const stale = row("SAM-8", "in-progress", "hotfix-x");
  const rows = { filed: [other, filed], older: [ready, other, filed], past: [ready, landed, other], two: [stale, other, filed] }[env.STUB_LIST] ?? [other];
  const prd = process.argv.indexOf("--prd");
  console.log(JSON.stringify(prd < 0 ? rows : rows.filter((r) => r.prd === process.argv[prd + 1])));
} else if (cmd === "add") {
  const add = env.STUB_ADD ?? "added";
  if (add === "no-row" && process.argv.includes("--prd")) { console.error("backlog stub: no such row"); process.exit(1); }
  if (add === "fail") { console.log("backlog stub: the backlog is locked"); process.exit(1); }
  console.log(add === "queued" ? "queued f3: the hub has it" : "added SAM-90");
}
`;

/** sessions' door: the real one, but its records are STUB_SESSIONS's JSON, and a record's `live` and `pending` fields (a live session's pid, a start claim's) answer liveState and pendingPid. */
const SESSIONS_STUB = `import * as fs from "node:fs";
export * from "./door-real.ts";
const file = process.env.STUB_SESSIONS;
const all = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {});
export const readRecordStrict = (_dir, name) => all()[name] ?? null;
export const writeRecord = (_dir, name, fields, { when } = {}) => {
  if (when && !when(readRecordStrict(_dir, name))) return null;
  const next = { ...readRecordStrict(_dir, name), ...fields };
  fs.writeFileSync(file, JSON.stringify({ ...all(), [name]: next }));
  return next;
};
export const liveState = (r) => (r?.live ? { state: "live", pid: Number(r.live), startedMs: 0 } : { state: "dead" });
export const pendingPid = (_dir, name) => Number(all()[name]?.pending) || null;
`;

/** The stubs over TOOL: the real sessions door kept as door-real.ts, under the stub's re-export. */
export function stubTool(tool: string): void {
  renameSync(join(tool, "loops/sessions/door.ts"), join(tool, "loops/sessions/door-real.ts"));
  const stub = (rel: string, text: string) => {
    mkdirSync(dirname(join(tool, rel)), { recursive: true });
    writeFileSync(join(tool, rel), text, { mode: 0o755 });
  };
  stub("loops/commands/new.sh", NEW_SH);
  stub("loops/sessions/session.sh", SESSION_SH);
  stub("loops/prompt.sh", PROMPT_SH);
  stub("loops/sessions/door.ts", SESSIONS_STUB);
  stub("loops/commands/backlog-front.ts", BACKLOG_STUB);
}
