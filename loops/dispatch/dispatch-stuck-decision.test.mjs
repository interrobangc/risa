// The stuck orchestrator's decision (B-408): dispatch-stuck.ts's pure parts.
// The tick that acts on it is dispatch-stuck-tick.test.mjs's.
import { describe, expect, it } from "vitest";
import {
  STUCK_OPTIONS,
  STUCK_PLAN_OPTIONS,
  stuckAnswer,
  stuckClock,
  stuckDecision,
  stuckSettings,
} from "./dispatch-stuck.ts";
import { busyUnder } from "../test-support/dispatch-calls.ts";
import { busyCommand, liveBackground } from "./live-work.ts";
import { onlyWaits } from "./only-waits.ts";
import { STUCK_IDLE_OPTIONS, STUCK_SESSION } from "./names.ts";

describe("the stuck decision", () => {
  const NOW = Date.parse("2027-01-15T12:00:00Z");
  const LIMIT = 30 * 60_000;
  const ago = (min) => new Date(NOW - min * 60_000).toISOString();
  const sess = (extra = {}) => ({
    name: "prd-x",
    pid: 100,
    kind: "prd",
    topic: "x",
    managed: true,
    auto: true,
    live: true,
    ...extra,
  });
  const own = (extra = {}) => ({
    session: "prd-x",
    pid: 100,
    agent: null,
    lastStart: ago(41),
    lastEnd: ago(40),
    stoppedAt: ago(40),
    running: {},
    ...extra,
  });
  const agent = (extra = {}) => ({ ...own(), agent: "a1", stoppedAt: null, ...extra });
  const decide = (facts = {}) =>
    stuckDecision({ sessions: [sess()], heartbeats: [own()], limitMs: LIMIT, now: NOW, ...facts });
  const asks = (facts) => decide(facts).filter((a) => a.type === "ask");

  it("asks once about an orchestrator quiet for the limit, then waits on its question", () => {
    const [a] = asks();
    expect(a).toMatchObject({ session: "prd-x", pid: 100, topic: "x", since: Date.parse(ago(40)) });
    expect(a.text).toMatch(/prd-x looks stuck: no tool call for 40m/);
    expect(asks({ heartbeats: [own({ lastEnd: ago(29), stoppedAt: ago(29) })] })).toEqual([]);
    const open = { id: "a1", topic: "x", kind: "question", session: STUCK_SESSION };
    expect(decide({ entries: { "prd-x": { pid: 100, since: 0, askId: "a1" } }, asks: [open] })).toEqual([]);
  });

  it("asks about one whose only command is watch --wait (or ask --wait)", () => {
    const waiting = (command) => own({ running: { t1: { tool: "Bash", at: ago(41), command } } });
    expect(asks({ heartbeats: [waiting("pnpm prd watch x --wait --timeout 3600")] })).toHaveLength(1);
    expect(asks({ heartbeats: [waiting("pnpm prd ask --wait a7")] })).toHaveLength(1);
    expect(asks({ heartbeats: [waiting("pnpm test")] })).toEqual([]);
    expect(onlyWaits("pnpm prd watch x --json")).toBe(false);
  });

  it("asks about one whose last turn never ended: the idle lane leaves it to this check (RISA-5240)", () => {
    const failed = own({ busyAt: ago(41), stoppedAt: ago(50), lastStart: ago(51), lastEnd: ago(51) });
    expect(asks({ heartbeats: [failed] })).toHaveLength(1);
    // Its topic's open question explains a session that ended its turn, not this one.
    const open = [{ id: "a9", kind: "question", topic: "x", state: "open" }];
    expect(asks({ heartbeats: [failed], asks: open })).toHaveLength(1);
    expect(asks({ heartbeats: [{ ...failed, stoppedAt: ago(41) }], asks: open })).toEqual([]);
  });

  it("reads a wait in every spelling, and a background command by its live process (RISA-2643)", () => {
    for (const w of [
      "risa watch x --wait",
      "risa messages --wait",
      "risa ask --wait a3",
      "node /r/loops/commands/cli.ts watch x --wait",
    ])
      expect(onlyWaits(w)).toBe(true);
    expect(onlyWaits("risa watch x --json")).toBe(false);
    expect(onlyWaits("risa slice x 3")).toBe(false);
    expect(onlyWaits("risa wait any && pnpm test")).toBe(false);
    for (const then of ["; pnpm test", " && pnpm test", " || pnpm test", "\npnpm test"])
      expect(onlyWaits(`risa watch x --wait${then}`)).toBe(false);
    for (const then of ['; echo "exit $?"', " || true", "; echo done; exit 0", " 2>&1; echo $?"])
      expect(onlyWaits(`risa ask x --wait${then}`)).toBe(true);
    for (const then of [
      '; echo "x"; pnpm test',
      "; true && pnpm test",
      '; echo "$(pnpm test)"',
      "; pnpm test; true",
    ])
      expect(onlyWaits(`risa ask x --wait${then}`)).toBe(false);
    expect(onlyWaits("bash -c 'risa wait any; echo $?' < /dev/null && pwd")).toBe(true);
    // A quoted word, a redirect or a pipe hides nothing that follows it (s101137.1).
    expect(onlyWaits('risa ask x --wait; echo "x" >&2')).toBe(true);
    expect(onlyWaits('risa wait any > "$f" 2>&1')).toBe(true);
    for (const then of [
      '; echo "x" >&2; pnpm test',
      '; echo "x" | tee f; pnpm test',
      '; echo "x" & pnpm test',
    ])
      expect(onlyWaits(`risa wait any${then}`)).toBe(false);
    expect(onlyWaits('risa wait any > "$f"; pnpm test')).toBe(false);
    // Its input and a comment are no command (s101143.4); what follows them is.
    for (const mark of ["EOF", "'EOF'"]) {
      const ask = `risa ask x --wait <<${mark}\nwhich one; or both?\nEOF`;
      expect(onlyWaits(ask)).toBe(true);
      expect(onlyWaits(`${ask}\npnpm test`)).toBe(false);
      expect(onlyWaits(ask.replace("\n", "; pnpm test\n"))).toBe(false);
    }
    expect(onlyWaits("risa wait any\n# done")).toBe(true);
    expect(onlyWaits("risa wait any\n# then\npnpm test")).toBe(false);
    // Whatever quotes a comment or the input holds (RISA-5334); a `#` in a quoted word is no comment.
    expect(onlyWaits("risa wait any\n# it's done")).toBe(true);
    expect(onlyWaits("# it's the wait\nrisa wait any\n# that's \"all\"")).toBe(true);
    expect(onlyWaits("cat > q <<'EOF'\nit's which?\nEOF\nrisa ask x --wait\n# it's asked")).toBe(true);
    for (const then of [
      "\n# it's done\npnpm test",
      '; echo "a\n# b"; pnpm test',
      '; echo "x # y"; pnpm test',
      " <<EOF\n$(pnpm test)\nEOF",
    ])
      expect(onlyWaits(`risa wait any${then}`)).toBe(false);
    expect(onlyWaits("bash -c 'risa wait any\n# done'\npnpm test")).toBe(false);
    expect(onlyWaits("bash -c 'risa wait any;'")).toBe(true);
    expect(onlyWaits("bash -c 'risa wait any; pnpm test'")).toBe(false);
    expect(onlyWaits("zsh -c eval 'risa wait any' < /dev/null && pwd")).toBe(true);
    const loop = `for n in 1 2 3; do risa slice x "$n"; done`;
    const beats = [own({ background: { t1: { command: loop, at: ago(40), taskId: "b1" } } })];
    // Claude Code's shell re-quotes it under a wrapper shell under the session.
    const table = new Map([
      [
        200,
        {
          ppid: 100,
          args: `/bin/zsh -c source /s/snap.sh && eval 'for n in 1 2 3; do risa slice x \\"$n\\"; done' < /dev/null`,
        },
      ],
      [201, { ppid: 200, args: "node /r/bin/risa slice x 2" }],
    ]);
    expect(liveBackground(beats, 100, table)).toBe(true);
    // Its process gone: no; another pid's beat: no.
    expect(
      liveBackground(beats, 100, new Map([[201, { ppid: 100, args: "node /r/bin/risa slice x 2" }]])),
    ).toBe(false);
    expect(liveBackground([{ ...beats[0], pid: 99 }], 100, table)).toBe(false);
  });

  it("reads a wait through the shell that runs it, as macOS's ps prints it (RISA-5333)", () => {
    // Claude Code's wrapper: the command one quoted word, each line's end `\\012`.
    const shell = (/** @type {string} */ command) =>
      `/bin/zsh -c source /s/snap.sh && { unalias -- 'which'; } || true && eval '${command
        .replaceAll("'", `'"'"'`)
        .replaceAll("\n", "\\012")}' < /dev/null && pwd -P >| /t/cwd`;
    const busy = (/** @type {string} */ command) => busyCommand(shell(command), () => null);
    for (const mark of ["EOF", "'EOF'"]) {
      const ask = `risa ask x --wait <<${mark}\nwhich one; or it's both?\nEOF`;
      expect(busy(ask)).toBe(false);
      expect(busy(`${ask}\nrisa slice x 3`)).toBe(true);
    }
    expect(busy("risa wait any\n# it's done")).toBe(false);
    expect(busy("risa wait any; echo 'x'; risa slice x 3")).toBe(true);
    expect(busy("risa slice x 3")).toBe(true);
    // A question with a `;` in it, quoted for the shell and bare in the process it starts.
    const asked = 'risa ask --topic x --question "Which; or it\'s both?" --wait';
    expect(onlyWaits(asked)).toBe(true);
    expect(onlyWaits(`${asked}; pnpm test`)).toBe(false);
    expect(onlyWaits('risa ask --question "a; b"; pnpm test --wait')).toBe(false);
    expect(busy(asked)).toBe(false);
    expect(onlyWaits('risa ask x --question "say \\"a; b\\" ok" --wait')).toBe(true);
    expect(onlyWaits('risa ask x --question "a; b" --wait | tee "a b"; pnpm test')).toBe(false);
    expect(onlyWaits("risa ask x --wait <<EOF\nuse \\`x\\`; or not?\nEOF")).toBe(true);
    // A command the shell runs to build the question is work; reading a file is over at once.
    expect(onlyWaits('risa ask x --question "$(pnpm test; cat f)" --wait')).toBe(false);
    expect(onlyWaits("risa ask x --question `pnpm test` --wait")).toBe(false);
    expect(onlyWaits('risa ask x --question "$(cat q.md)" --wait')).toBe(true);
    expect(onlyWaits("risa ask x --question 'what does `x; y` do' --wait")).toBe(true);
    const front = (/** @type {string} */ rest) => busyCommand(`node /r/bin/risa ${rest}`, () => rest);
    expect(front("ask --topic x --question Which; or it's both? --wait")).toBe(false);
    expect(front("slice x 3")).toBe(true);
    // The one wait's child for a job or a declared wait (RISA-5624); a job's own runner is no wait.
    expect(front("job wait gate-20270115-080000-1a2b")).toBe(false);
    expect(front("job start --label land -- risa land gate")).toBe(true);
  });

  it("reads a wait whatever its question nests: a heredoc, a sum, a quoted path, a quoted script", () => {
    const waits = [
      // RISA-5359: the question a file's text, its wait on the same line or the next.
      "risa ask x --question \"$(cat <<'EOF'\nWhich one; or it's both?\nEOF\n)\" --wait",
      "risa ask x --question \"$(cat <<'EOF'\nWhich one?\nEOF\n)\"\nrisa ask --wait a7",
      // RISA-5360: arithmetic runs nothing.
      "risa wait any --timeout $((60*60))",
      'risa wait any --timeout "$(( (n + 5) * 60 ))"',
      "risa wait any --timeout $((600 / 60))",
      'risa wait any --timeout "$(( MS / 1000 ))"',
      "risa wait any --timeout $(( $(cat f) / 2 ))",
      "risa wait any --timeout $((n & 3 || (a && b)))",
      "risa wait any --timeout $((\n60*60\n))",
      // RISA-5361: a quoted path inside the quoted word.
      'risa ask --wait "$(cat "$T/id")"',
      'risa ask --wait $(cat "$T/my id")',
      // RISA-5362: the script's own quotes.
      `bash -c 'risa ask x --question "a; b" --wait'`,
      `bash -c "risa ask x --question \\"a; b\\" --wait"`,
      `bash -c 'risa ask x --question '\\''a; b'\\'' --wait; echo $?' < /dev/null`,
      `bash -c 'risa ask --wait "$(cat "$T/id")"'`,
      "{ bash -c 'risa wait any'; }",
      "{ risa wait any; echo $?; } 2>&1",
      // RISA-5390: a group piped to a file.
      "{ risa wait any; } | tee f",
      "{ risa wait any; } |& tee f",
      "risa wait any 2>&1 | grep -v x | tail -5",
      "risa wait any | sort | uniq -c",
      "risa wait any | /usr/bin/tail -5",
      "risa wait any >| f",
      // RISA-5391: in the background, with nothing beside it but a wait for it.
      "risa wait any > f 2>&1 & wait $!",
      'risa wait any & echo started; wait "$!"',
      "risa wait any & wait %1",
      "{ risa wait any; } & echo started",
      "bash -c 'risa wait any' &> f & wait",
    ];
    for (const w of waits) {
      expect(onlyWaits(w), w).toBe(true);
      for (const then of ["; pnpm test", "\npnpm test", " & pnpm test", ' "$(pnpm test)"'])
        expect(onlyWaits(w + then), w + then).toBe(false);
    }
    for (const w of [
      "risa wait any &",
      "{ risa wait any; } &",
      "bash -c 'risa wait any' &",
      "{ risa wait any & }",
      "(risa wait any &)",
    ])
      expect(onlyWaits(w), w).toBe(true);
    // An empty comment is one too.
    expect(onlyWaits("risa wait any\n#\n# waiting")).toBe(true);
    for (const work of [
      'risa ask x --question "$(cat <<EOF\n$(pnpm test)\nEOF\n)" --wait',
      'risa ask x --question "$(cat f\npnpm test)" --wait',
      "risa wait any --timeout $(($(pnpm test) * 60))",
      "risa wait any --timeout $((pnpm test); (pnpm check))",
      "risa wait any --timeout $((pnpm test) && (pnpm check))",
      "{ risa wait any; pnpm test; }",
      "{ risa wait any; } & pnpm test",
      "{ risa wait any; pnpm test; } | tee f",
      "risa wait any & echo x & pnpm test",
      "{ risa wait any & } && pnpm test",
      "(risa wait any &); pnpm test",
      // What is piped to runs beside the wait; only a reader of its output is none.
      "risa wait any | pnpm test",
      "{ risa wait any; } | xargs pnpm test",
      "risa wait any | tee >(pnpm test)",
      `risa wait any | awk 'BEGIN { system("pnpm test") }'`,
      "risa wait any | sed '1e pnpm test'",
      // The shell's `wait` for something else.
      "pnpm test & risa wait any; wait",
      "pnpm test & risa wait any & wait",
      "pnpm test & risa wait any & wait %1",
      "risa wait any & echo x; pnpm test & wait $!",
      "pnpm test & bash -c 'risa wait any' & wait",
      "pnpm test & pid=$!; risa wait any & wait $pid",
      "risa wait any &\npnpm test",
      "(risa wait any) & pnpm test",
      "bash -c 'risa wait any & pnpm test'",
      // The outer shell runs it, whatever quotes the script has round it.
      `bash -c "risa ask x --question '$(pnpm test; cat f)' --wait"`,
      // A `)` in a comment closes nothing.
      'risa ask --wait "$(cat "f" # )\npnpm test\n)"',
      'risa ask --wait "$(cat "$(pnpm test)")"',
      `bash -c 'risa ask x --question "a; b" --wait; pnpm test'`,
      `bash -c 'risa ask x --question "$(pnpm test)" --wait'`,
      // Unreadable is work, and never a throw in the dispatcher's tick.
      `risa ask x --question ${'"$('.repeat(3000)} --wait`,
    ])
      expect(onlyWaits(work), work).toBe(false);
  });

  it("reads work before a wait, beside it and in a process substitution as work (RISA-5335)", () => {
    for (const work of [
      ...[";", " &", " &&", " ||", " |", "\n"].map((then) => `pnpm test${then} risa wait any`),
      "cd /a && pnpm test; risa wait any",
      "(pnpm test &); risa wait any",
      "bash -c 'pnpm test; risa wait any'",
      "pnpm test; bash -c 'risa wait any'",
      "bash run.sh & risa wait any",
      "A=$(pnpm test); risa wait any",
      "{ risa wait any; } 2>&1 & pnpm test",
      "{ risa wait any; } > out | pnpm test",
      "risa wait any < <(pnpm test)",
      "{ risa wait any; } > >(pnpm test)",
      // RISA-5400: a printed word's too.
      "risa wait any; echo x > >(pnpm test)",
      "risa wait any & echo x > >(pnpm test); wait",
      // A reader by its whole name, and a filter whose program runs a command.
      "risa wait any | tail.sh",
      "risa wait any | sed 's/a/b/e'",
      `risa wait any | awk '{ print | "pnpm test" }'`,
      "risa wait any | awk -f run.awk",
      // A `>` inside its program is no redirect.
      `risa wait any | awk '$1 > 5{system("pnpm test")}'`,
      `risa wait any | awk '{print > "f";system("pnpm test")}'`,
      `risa wait any | awk '/a|b/{print | "pnpm test"}'`,
      'risa wait any | awk "$P"',
      "risa wait any | awk $P",
      "risa wait any | sed -n $p",
      "risa wait any | sed 's/a/b/; e pnpm test'",
      // Only a shell's script is one, not what the script is handed.
      "bash -c 'pnpm test' 'risa wait any'",
      "bash run.sh 'risa wait any'",
      "bash -c 'pnpm test' risa wait any",
      "pnpm test risa wait any",
      "sleep 7200; risa wait any",
      "tail -f log & risa wait any",
      "tail -n 5 --follow log; risa wait any",
      'tail "-f" log; risa wait any',
      "node big.mjs /x/risa report; risa wait any",
      "node test.mjs risa wait any",
      `eval "risa wait any" "; pnpm test"`,
      "bash --norc -c 'pnpm test' 'risa wait any'",
      "git commit -m x; risa wait any",
    ])
      expect(onlyWaits(work), work).toBe(false);
    for (const wait of [
      "cd /a/b && risa wait any",
      "export A=1; B=2 risa wait any",
      "A=$(cat f); risa ask --wait $A",
      "mkdir -p d; cat > d/q <<'EOF'\npnpm test; x\nEOF\nrisa ask x --wait",
      "risa messages; risa wait any",
      "timeout 60 risa wait any",
      "cd /a && sleep 5; risa wait any",
      "tail -6 a/out-f; head -c 700 b; git fetch -q; risa wait any",
      "bash -c cd /a && risa wait any",
      // RISA-5398: a plain filter.
      "risa wait any | sed -n 5p",
      "risa wait any 2>&1 | sed -n '1,20p' > f",
      "risa wait any | sed 's/a/b/g' | awk '{print $1}'",
      "risa wait any | awk -F: '{print $2}' 2>&1",
      // RISA-5399: a printed word's redirect.
      "risa wait any & echo started >&2; wait",
      "risa wait any & pid=$!; wait $pid",
      "risa wait any | sed -n '/x/p'",
      "risa wait any | sed 's/a/b/; s/c/d/' | awk -F '|' '{print $1}'",
      "risa wait any | awk '/a|b/ || $1 > 2'",
      "risa wait any |\n  jq .",
      "timeout 600 bash -c 'risa wait any'",
      "bash --norc --rcfile f -c 'risa wait any'",
      "timeout -k 5 600 pnpm exec risa wait any",
      "risa prd watch x --wait",
      "caffeinate -i pnpm -s risa wait any",
      'risa wait any | awk "{print \\$1}" | sed -ne 5p',
      "nohup bash -euo pipefail -c 'risa wait any' > f 2>&1 &",
      "sed -n 1,5p f; jq . f; cp a b; source ~/.env; [[ -f x ]] && pnpm risa messages; risa wait any",
      "cat>q <<EOF\nwhich?\nEOF\nrisa ask x --wait",
    ])
      expect(onlyWaits(wait), wait).toBe(true);
  });

  // RISA-5414: each `-k` more doubled the time; 40 took two minutes, past the case's limit.
  it("reads a timeout with many options and no duration at once", () => {
    expect(onlyWaits(`timeout ${"-k ".repeat(40)}; risa wait any`)).toBe(false);
    expect(onlyWaits("timeout -s KILL -k 5 --foreground -v 600 risa wait any")).toBe(true);
  });

  it("asks about one whose slice agent is hung: an old unfinished call is no recent heartbeat", () => {
    const hung = agent({
      lastStart: ago(90),
      lastEnd: ago(95),
      running: { t2: { tool: "Bash", at: ago(90) } },
    });
    expect(asks({ heartbeats: [own(), hung] })).toHaveLength(1);
    // An open Agent call of its own is that agent's to speak for.
    const call = own({ running: { t3: { tool: "Agent", at: ago(90) } } });
    expect(asks({ heartbeats: [call, hung] })).toHaveLength(1);
  });

  it("asks about a watch action unhandled for the limit, though the orchestrator is active", () => {
    const active = own({ lastEnd: ago(1), stoppedAt: ago(1) });
    const watch = (since, marks = []) => ({
      x: { state: { actions: { 2: { action: "restart", since } } }, marks },
    });
    const [a] = asks({ heartbeats: [active], watch: watch(ago(35)) });
    expect(a.text).toContain("slice 2's watch action (restart) has waited 35m unhandled");
    expect(asks({ heartbeats: [active], watch: watch(ago(20)) })).toEqual([]);
    // A mark for that slice since the action handled it.
    expect(asks({ heartbeats: [active], watch: watch(ago(35), [{ slice: "2", at: ago(30) }]) })).toEqual([]);
    expect(asks({ heartbeats: [active], watch: watch(ago(35), [{ slice: "3", at: ago(30) }]) })).toHaveLength(
      1,
    );
  });

  it("asks nothing with a recent agent heartbeat, a running command or an open question", () => {
    expect(asks({ heartbeats: [own(), agent({ lastStart: ago(5), lastEnd: ago(5) })] })).toEqual([]);
    expect(asks({ running: new Set(["prd-x"]) })).toEqual([]);
    expect(
      asks({
        heartbeats: [own({ running: { t1: { tool: "Bash", at: ago(41), command: "pnpm prd land x" } } })],
      }),
    ).toEqual([]);
    const question = { id: "a4", topic: "x", kind: "question", session: "prd-x" };
    expect(asks({ asks: [question] })).toEqual([]);
    expect(asks({ asks: [{ ...question, answeredAt: ago(2), answer: "yes" }] })).toHaveLength(1);
    expect(asks({ asks: [{ ...question, topic: "y" }] })).toHaveLength(1);
  });

  // RISA-1478: an orchestrator waiting on its slice agent ends its transcript on a notification.
  it("raises no notified stall while a slice agent of the session is active", () => {
    const notified = { sessions: [sess({ notifiedAt: Date.parse(ago(15)) })] };
    const recent = agent({ lastStart: ago(2), lastEnd: ago(2) });
    expect(asks({ ...notified, heartbeats: [own(), recent] })).toEqual([]);
    const old = agent({ lastStart: ago(35), lastEnd: ago(35) });
    const [a] = asks({ ...notified, heartbeats: [own(), old] });
    expect(a.text).toMatch(/prd-x looks stuck: a notification reached it 15m ago/);
  });

  it("leaves alone a session with no heartbeat ever, or another pid's", () => {
    expect(decide({ heartbeats: [] })).toEqual([]);
    expect(decide({ heartbeats: [own({ pid: 99 })] })).toEqual([]);
    expect(decide({ heartbeats: [agent()] })).toEqual([]);
  });

  it("ignores a session opened by hand, a planner opened by hand, a dead or rotating one", () => {
    for (const extra of [
      { managed: false },
      { auto: false },
      { kind: "plan", managed: false },
      { live: false },
      { rotating: true },
    ])
      expect(decide({ sessions: [sess(extra)] })).toEqual([]);
  });

  // RISA-2225: a planner idle on its plan skeptic, whose agent died without a hand-back.
  it("asks about a managed planner quiet past the limit with its subagent dead, never a rotation", () => {
    const plan = { name: "plan-t", pid: 300, kind: "plan", topic: "t", managed: true, live: true };
    const beat = own({
      session: "plan-t",
      pid: 300,
      running: { t1: { tool: "Agent", at: ago(41) } },
    });
    const skeptic = (min) => agent({ session: "plan-t", pid: 300, lastStart: ago(min), lastEnd: ago(min) });
    const facts = { sessions: [plan], heartbeats: [beat, skeptic(35)] };
    const [a] = asks(facts);
    expect(a).toMatchObject({ session: "plan-t", topic: "t", options: STUCK_PLAN_OPTIONS, idle: false });
    expect(a.options).not.toContain(STUCK_OPTIONS[0]);
    expect(a.text).toContain("SendMessage plan-t");
    // A fresh subagent heartbeat: it waits on its skeptic.
    expect(asks({ ...facts, heartbeats: [beat, skeptic(5)] })).toEqual([]);
    // Its card ask open (--wait): it waits on the user.
    const card = { id: "a9", topic: "t", kind: "question", card: true, session: "plan-t" };
    expect(asks({ ...facts, asks: [card] })).toEqual([]);
    // Answered "1" (its only option, leave it): no rotation.
    const entry = { "plan-t": { pid: 300, since: 0, askId: "a1" } };
    const q = [
      { id: "a1", topic: "t", kind: "question", session: STUCK_SESSION, answeredAt: ago(1), answer: "1" },
    ];
    expect(decide({ ...facts, entries: entry, asks: q })).toEqual([
      { type: "answered", session: "plan-t", answer: "leave", askId: "a1" },
    ]);
  });

  it("a tick gap resets the clocks", () => {
    const gap = stuckSettings({}).gapMs;
    expect(gap).toBe(600_000);
    expect(stuckSettings({}, 300).gapMs).toBe(900_000);
    expect(stuckSettings({ RISA_STUCK_MIN: "5" }).limitMs).toBe(300_000);
    expect(stuckClock(undefined, NOW, gap)).toBeNull();
    expect(stuckClock({ lastTickAt: NOW - 60_000 }, NOW, gap)).toBeNull();
    expect(stuckClock({ lastTickAt: NOW - gap - 1 }, NOW, gap)).toBe(NOW);
    expect(stuckClock({ lastTickAt: NOW - 60_000, clockFrom: NOW - 3_600_000 }, NOW, gap)).toBe(
      NOW - 3_600_000,
    );
    expect(asks({ clockFrom: NOW - 10 * 60_000 })).toEqual([]);
    const watch = { x: { state: { actions: { 2: { action: "nudge", since: ago(90) } } }, marks: [] } };
    expect(asks({ heartbeats: [own({ lastEnd: ago(1) })], watch, clockFrom: NOW - 10 * 60_000 })).toEqual([]);
    expect(asks({ clockFrom: NOW - 31 * 60_000 })).toHaveLength(1);
  });

  it("several going quiet together raise one report and no question", () => {
    const y = sess({ name: "prd-y", pid: 200, topic: "y" });
    const yBeat = own({ session: "prd-y", pid: 200, lastEnd: ago(50), stoppedAt: ago(50) });
    const facts = { sessions: [sess(), y], heartbeats: [own(), yBeat] };
    const out = decide(facts);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: "report", sessions: ["prd-x", "prd-y"] });
    expect(out[0].text).toContain("went quiet together");
    expect(decide({ ...facts, reported: [out[0].key] })).toEqual([]);
    // Quiet far apart: each its own question.
    const far = own({
      session: "prd-y",
      pid: 200,
      lastEnd: ago(200),
      stoppedAt: ago(200),
      lastStart: ago(200),
    });
    expect(asks({ ...facts, heartbeats: [own(), far] }).map((a) => a.session)).toEqual(["prd-x", "prd-y"]);
  });

  it("reads a --bg session's activity, never an age before its start (RISA-4122)", () => {
    // Its turn began 2m ago (busyAt, as `risa activity` reads it): no stall, its last tool call old or not.
    const working = own({ lastStart: ago(6000), lastEnd: ago(6000), stoppedAt: ago(6000), busyAt: ago(2) });
    expect(decide({ heartbeats: [working], clockFrom: NOW - 6164 * 60_000 })).toEqual([]);
    // Started 12m ago, with no stamp of its own (none at all, or an earlier session's): unknown, nothing filed.
    const started = { sessions: [sess({ startedAt: NOW - 12 * 60_000 })], clockFrom: NOW - 6164 * 60_000 };
    expect(
      decide({ ...started, heartbeats: [own({ lastStart: null, lastEnd: null, stoppedAt: null })] }),
    ).toEqual([]);
    expect(decide({ ...started, heartbeats: [own({ lastEnd: ago(6000), stoppedAt: ago(6000) })] })).toEqual(
      [],
    );
    // Idle past the limit by its own stamps since its start: still asked.
    const [a] = asks({ sessions: [sess({ startedAt: NOW - 90 * 60_000 })] });
    expect(a.text).toMatch(/no tool call for 40m/);
  });

  it("each answer does what it says", () => {
    expect(stuckAnswer(STUCK_OPTIONS[0])).toBe("rotate");
    expect(stuckAnswer("1")).toBe("rotate");
    expect(stuckAnswer(STUCK_OPTIONS[1])).toBe("leave");
    expect(stuckAnswer("who knows")).toBe("leave");
    const entry = (extra = {}) => ({ "prd-x": { pid: 100, since: 0, askId: "a1", ...extra } });
    const q = (extra = {}) => [{ id: "a1", topic: "x", kind: "question", session: STUCK_SESSION, ...extra }];
    expect(decide({ entries: entry(), asks: q({ answeredAt: ago(1), answer: STUCK_OPTIONS[0] }) })).toEqual([
      { type: "answered", session: "prd-x", answer: "rotate", askId: "a1" },
      { type: "rotate", session: "prd-x", pid: 100, topic: "x" },
    ]);
    expect(decide({ entries: entry(), asks: q({ answeredAt: ago(1), answer: STUCK_OPTIONS[1] }) })).toEqual([
      { type: "answered", session: "prd-x", answer: "leave", askId: "a1" },
    ]);
    expect(decide({ entries: entry(), asks: q({ doneAt: ago(1) }) })).toEqual([
      { type: "answered", session: "prd-x", answer: "leave", askId: "a1" },
    ]);
    expect(decide({ entries: entry({ answer: "leave" }) })).toEqual([]);
    expect(decide({ entries: entry({ answer: "rotate", triedAt: NOW - 60_000 }) })).toEqual([]);
    expect(decide({ entries: entry({ answer: "rotate", triedAt: NOW - LIMIT }) })).toEqual([
      { type: "rotate", session: "prd-x", pid: 100, topic: "x" },
    ]);
    // The stall over: its entry clears and its open question is dismissed.
    const active = own({ lastEnd: ago(1) });
    expect(decide({ heartbeats: [active], entries: entry(), asks: q() })).toEqual([
      { type: "clear", session: "prd-x", askId: "a1" },
    ]);
    expect(
      decide({ sessions: [sess({ pid: 101 })], heartbeats: [], entries: entry({ answer: "leave" }) }),
    ).toEqual([{ type: "clear", session: "prd-x", askId: null }]);
  });

  // RISA-1124: a standing topic idle with nothing runnable isn't a stalled wave.
  it("asks an idle standing topic to close it out or leave it, never a mid-wave rotate", () => {
    const idleWhy = (topic) => (topic === "x" ? "no waiting items" : null);
    const [a] = asks({ idleWhy });
    expect(a).toMatchObject({ session: "prd-x", topic: "x", options: STUCK_IDLE_OPTIONS, idle: true });
    expect(a.text).toMatch(
      /^prd-x is idle and holding a lane: x is a standing topic with no slice in flight/,
    );
    expect(a.text).toContain("(no waiting items)");
    expect(a.text).toMatch(/Close it out \(risa rm\), or leave it\?$/);
    expect(a.text).not.toMatch(/mid-wave|rotate/i);
    expect(a.options).toEqual(["close it out", "leave it"]);
    // A slice in flight (or something runnable): idleWhy is null, and the ask is today's.
    const [b] = asks({ idleWhy: () => null });
    expect(b).toMatchObject({ options: STUCK_OPTIONS, idle: false });
    expect(b.text).toMatch(
      /^prd-x looks stuck: no tool call for 40m.*Rotate it now \(mid-wave\), or leave it\?$/,
    );
    expect(asks()[0].text).toBe(b.text);
  });

  it("an idle question's answer closes (a plain rotate), never rotates mid-wave", () => {
    expect(stuckAnswer(STUCK_IDLE_OPTIONS[0], true)).toBe("close");
    expect(stuckAnswer("1", true)).toBe("close");
    expect(stuckAnswer(STUCK_IDLE_OPTIONS[1], true)).toBe("leave");
    expect(stuckAnswer("rotate it now", true)).toBe("leave");
    expect(stuckAnswer("close it out")).toBe("leave");
    const entry = { "prd-x": { pid: 100, since: 0, askId: "a1", idle: true } };
    const q = [
      { id: "a1", topic: "x", kind: "question", session: STUCK_SESSION, answeredAt: ago(1), answer: "1" },
    ];
    expect(decide({ entries: entry, asks: q })).toEqual([
      { type: "answered", session: "prd-x", answer: "close", askId: "a1" },
      { type: "close", session: "prd-x", pid: 100, topic: "x" },
    ]);
    // Another machine's lead holds no topic's session: its close is this machine's.
    expect(decide({ entries: entry, asks: q, gates: { project: "tower leads the project" } })[1]).toEqual({
      type: "close",
      session: "prd-x",
      pid: 100,
      topic: "x",
    });
  });

  it("a paused dispatcher does nothing", () => {
    expect(decide({ paused: true })).toEqual([]);
  });

  it("counts a pnpm prd command under the session as running, a wait not", () => {
    const table = (args) =>
      new Map([
        [100, { ppid: 1, args: "claude pnpm prd land x" }],
        [101, { ppid: 100, args: "bash -c x" }],
        [102, { ppid: 101, args }],
      ]);
    expect(busyUnder(100, table("pnpm prd land x"))).toBe(true);
    expect(busyUnder(100, table("node /r/loops/commands/cli.ts check --quick"))).toBe(true);
    expect(busyUnder(100, table("pnpm prd watch x --wait"))).toBe(false);
    expect(busyUnder(100, table("pnpm prd ask --wait a3"))).toBe(false);
    expect(busyUnder(100, table("sleep 60"))).toBe(false);
  });
});
