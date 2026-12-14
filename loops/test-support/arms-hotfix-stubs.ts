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

/** commands/new.sh: the hotfix's folder in the main checkout's .loops, nothing else. */
const NEW_SH = script(`main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
mkdir -p "$main/.loops/hotfix-$2"`);
const OPEN_SH = script(`exit "\${STUB_OPEN:-0}"`);
const SESSION_SH = script(
  `if [[ -n \${STUB_SESSION:-} ]]; then echo "session stub: no start" >&2; exit "$STUB_SESSION"; fi`,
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

const RUN_TS = `const fs = process.getBuiltinModule("node:fs");\n${NODE_LINES}\n`;

/**
 * The backlog command: show answers ID's item with STUB_ITEM's status (open: triaged; done: ready;
 * claimed, mine: in progress with hotfix-other's, or hotfix-x's, claim note; fail: exit 1), add
 * answers STUB_ADD's way (added SAM-90; queued f3; fail), list (--json --notes) answers STUB_LIST's
 * way, each row in progress unless named (filed: SAM-90 with hotfix-x's claim note beside another
 * item; older: filed's after a ready SAM-5 carrying the note; past: the ready SAM-5 and a landed
 * SAM-6 carrying it, beside the other; two: filed's and an in-progress SAM-8 carrying it; none: only
 * the other item),
 * set succeeds.
 */
const BACKLOG_STUB = `import * as fs from "node:fs";
${NODE_LINES}
const [cmd, id] = process.argv.slice(2);
const how = env.STUB_ITEM ?? "open";
if (cmd === "show") {
  if (how === "fail") { console.error("backlog stub: no such item"); process.exit(1); }
  const status = { open: "triaged", done: "ready", claimed: "in-progress", mine: "in-progress" }[how];
  const notes = { claimed: "- Hotfix hotfix-other opened by agent\\n", mine: "- Hotfix hotfix-x opened by agent\\n" }[how] ?? "- Seen on the export page\\n";
  process.stdout.write(\`\${id} · bug · Widget export drops the last row\\n  status: \${status}\\n  prd: fixes-urgent\\n\\n\${notes}\`);
} else if (cmd === "list") {
  const row = (id, status, who) => ({ id, prd: "fixes-urgent", status, notes: \`- Hotfix \${who} opened by agent\` });
  const other = row("SAM-12", "in-progress", "hotfix-other");
  const filed = row("SAM-90", "in-progress", "hotfix-x");
  const ready = row("SAM-5", "ready", "hotfix-x");
  const landed = row("SAM-6", "landed", "hotfix-x");
  const stale = row("SAM-8", "in-progress", "hotfix-x");
  const rows = { filed: [other, filed], older: [ready, other, filed], past: [ready, landed, other], two: [stale, other, filed] }[env.STUB_LIST] ?? [other];
  console.log(JSON.stringify(rows));
} else if (cmd === "add") {
  const add = env.STUB_ADD ?? "added";
  if (add === "fail") { console.log("backlog stub: the backlog is locked"); process.exit(1); }
  console.log(add === "queued" ? "queued f3: the hub has it" : "added SAM-90");
}
`;

/** sessions.mjs: run, get and set on STUB_SESSIONS's JSON (get of no record fails), pending and live fail (no start claim, no live record); imported, the real one. */
const SESSIONS_STUB = `import * as fs from "node:fs";
import { isMain } from "../shared/is-main.mjs";
export * from "./sessions-real.mjs";
if (isMain(import.meta.url)) {
  ${NODE_LINES}
  const file = env.STUB_SESSIONS;
  const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const [cmd, name, ...rest] = process.argv.slice(2);
  if (cmd === "get") {
    if (!all[name]) process.exit(1);
    console.log(all[name][rest[0]] ?? "");
  } else if (cmd === "set") {
    all[name] ??= {};
    for (const kv of rest) {
      const at = kv.indexOf("=");
      all[name][kv.slice(0, at)] = kv.slice(at + 1);
    }
    fs.writeFileSync(file, JSON.stringify(all));
  } else if (cmd === "pending" || cmd === "live") process.exit(1);
}
`;

/** The stubs over TOOL: the real sessions module kept as sessions-real.mjs, under the stub's re-export. */
export function stubTool(tool: string): void {
  renameSync(join(tool, "loops/sessions/sessions.mjs"), join(tool, "loops/sessions/sessions-real.mjs"));
  const stub = (rel: string, text: string) => {
    mkdirSync(dirname(join(tool, rel)), { recursive: true });
    writeFileSync(join(tool, rel), text, { mode: 0o755 });
  };
  stub("loops/commands/new.sh", NEW_SH);
  stub("loops/sessions/open-session.sh", OPEN_SH);
  stub("loops/sessions/session.sh", SESSION_SH);
  stub("loops/prompt.sh", PROMPT_SH);
  stub("loops/dispatch/run.ts", RUN_TS);
  stub("loops/sessions/sessions.mjs", SESSIONS_STUB);
  stub("backlog/backlog.mjs", BACKLOG_STUB);
}
