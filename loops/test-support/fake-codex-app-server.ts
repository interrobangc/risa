// A fake `codex app-server` (offload-codex-app-server-1), run as `codex [global options] app-server …` through a shim on PATH
// (`codexShim`). JSON lines on stdio. It answers initialize, thread/start (thread id FAKE_THREAD_ID), thread/resume,
// turn/start (turn ids turn-1, turn-2, …), turn/steer, turn/interrupt, hooks/list and account/rateLimits/read, and appends every
// message it receives, and its argv, to the file FAKE_CODEX_RECORD (one JSON line each; the argv line is
// `{"argv":[…],"pid":…,"ppid":…}`, ppid its driver's; a `%p` in the path is its pid, a file a run). FAKE_CODEX_SCRIPT names a file of cue lines `{"on":"<method>","send":[<messages>]}`: on
// receiving that method it writes those messages (notifications, or requests holding an id, as approvals do).
// `{"on":…,"exit":<code>}` makes it exit on that method without replying; `{"on":…,"raw":[<lines>]}` writes those
// text lines (garbled replies, log lines) in place of the reply (`"raw":[]`: no reply at all; `%id` in one is the request's id);
// `{"on":…,"before":[<messages>]}` writes those ahead of the reply.
// A turn/start or turn/steer sent with a `clientUserMessageId` is followed by its text's `userMessage` item, which gives
// the id back as `clientId`, unless a cue on it has `"noItem":true`.
// `{"on":…,"has":"<text>"}` narrows any cue to a message whose params hold that text.
// `{"on":…,"error":{code,message}}` replies with that error (a refused steer). `{"on":…,"grandchild":true}` spawns
// a process in a group of its own (detached) that ignores SIGTERM, a tool outliving its turn, recording
// `{"grandchild":<pid>}`; `{"on":"close","stay":true}`, cued before it starts, keeps the fake running through
// SIGTERM and its stdin closing (an app-server that won't close).
import { spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { wholeLines } from "./whole-lines.ts";

/** Writes a `codex` shim into BIN that runs this fake with node; its path. */
export function codexShim(bin: string): string {
  const file = join(bin, "codex");
  writeFileSync(
    file,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fileURLToPath(import.meta.url))} "$@"\n`,
  );
  chmodSync(file, 0o755);
  return file;
}

/** The messages (and argv line) the fake recorded in FILE, oldest first. */
export function fakeRecord(file: string): any[] {
  return wholeLines(file).map((l) => JSON.parse(l));
}

/** Options codex takes only before its subcommand (`codex --help` lists them, `codex app-server --help` doesn't). */
const GLOBAL_ONLY = ["--dangerously-bypass-hook-trust"];

/** What the fake's `hooks/list` names: a hook of the launch's own flags, and one of the user's. */
export const FAKE_HOOKS = [
  { key: "/<session-flags>/config.toml:stop:0:0", source: "sessionFlags", currentHash: "sha256:own" },
  { key: "/home/test/.codex/hooks.json:stop:0:0", source: "user", currentHash: "sha256:theirs" },
];

/** The notification that a text sent under CLIENTID is in turn TURNID. */
export const userItem = (
  clientId: string | null,
  turnId: string,
  content: unknown = [],
  threadId = "thread-fake-1",
) => ({
  method: "item/completed",
  params: { threadId, turnId, item: { type: "userMessage", id: `u-${clientId}`, clientId, content } },
});

function run() {
  // Whether it runs at all, asked before a launch: no run of its own to record.
  if (process.argv[2] === "--version") return;
  const record = process.env.FAKE_CODEX_RECORD?.replace("%p", String(process.pid));
  const scriptFile = process.env.FAKE_CODEX_SCRIPT;
  const threadId = process.env.FAKE_THREAD_ID ?? "thread-fake-1";
  const rec = (v: unknown) => record && appendFileSync(record, JSON.stringify(v) + "\n");
  const send = (m: object) => process.stdout.write(JSON.stringify(m) + "\n");
  rec({ argv: process.argv.slice(2), pid: process.pid, ppid: process.ppid });
  // As codex 0.177.4: a global option after the subcommand is refused, exit 2.
  const sub = process.argv.indexOf("app-server");
  const late = process.argv.slice(sub + 1).find((a: string) => GLOBAL_ONLY.includes(a));
  if (sub >= 0 && late) {
    process.stderr.write(`error: unexpected argument '${late}' found\n`);
    process.exit(2);
  }
  let turns = 0;
  const cues = () =>
    scriptFile && existsSync(scriptFile)
      ? readFileSync(scriptFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l: string) => JSON.parse(l))
      : [];
  /** A script line `{ on: "hooks/list", hooks }` names others. */
  const listedHooks = () => cues().find((c: any) => c.on === "hooks/list" && c.hooks)?.hooks ?? FAKE_HOOKS;
  const rateLimits = {
    limitId: "codex",
    primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 2_000_000_000 },
    secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 2_100_000_000 },
  };
  const result = (method: string, params: any) => {
    switch (method) {
      case "initialize":
        return { userAgent: "fake-codex/0", codexHome: "/fake" };
      case "thread/start":
        // As codex 0.177.4: the model the thread runs on, its own default when asked for none.
        return { thread: { id: threadId }, model: params?.model ?? "gpt-fake-default" };
      case "thread/resume":
        return { thread: { id: params?.threadId ?? threadId }, model: params?.model ?? "gpt-fake-default" };
      case "turn/start":
        return { turn: { id: `turn-${++turns}`, status: "inProgress" } };
      case "turn/steer":
        return { turnId: params?.expectedTurnId ?? `turn-${turns}` };
      case "hooks/list":
        return { data: (params?.cwds ?? []).map((cwd: string) => ({ cwd, hooks: listedHooks() })) };
      case "account/rateLimits/read":
        return { rateLimits, rateLimitsByLimitId: { codex: rateLimits } };
      default:
        return {};
    }
  };
  const stays = () => cues().some((c: any) => c.on === "close" && c.stay);
  if (stays()) process.on("SIGTERM", () => {});
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      rec(msg);
      if (typeof msg.method !== "string") continue;
      const hit = cues().filter(
        (c: any) => c.on === msg.method && (!c.has || JSON.stringify(msg.params).includes(c.has)),
      );
      const quit = hit.find((c: any) => c.exit !== undefined);
      if (quit) process.exit(quit.exit);
      const raw = hit.find((c: any) => Array.isArray(c.raw));
      const refuse = hit.find((c: any) => c.error !== undefined);
      if (hit.some((c: any) => c.grandchild)) {
        const g = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1e3)"], {
          detached: true,
          stdio: "ignore",
        });
        g.unref();
        rec({ grandchild: g.pid });
      }
      for (const cue of hit) for (const m of cue.before ?? []) send(m);
      if (raw) for (const l of raw.raw) process.stdout.write(l.replace("%id", String(msg.id)) + "\n");
      else if (refuse && msg.id !== undefined) send({ id: msg.id, error: refuse.error });
      else if (msg.id !== undefined) {
        const answer: any = result(msg.method, msg.params);
        send({ id: msg.id, result: answer });
        const clientId = msg.params?.clientUserMessageId;
        if (clientId && !hit.some((c: any) => c.noItem))
          send(userItem(clientId, answer.turn?.id ?? answer.turnId, msg.params.input, threadId));
      }
      for (const cue of hit) for (const m of cue.send ?? []) send(m);
    }
  });
  process.stdin.on("end", () => {
    if (stays()) setInterval(() => {}, 1e3);
    else process.exit(0);
  });
}

if (isMain(import.meta.url)) run();
