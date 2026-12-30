// `pnpm prd rotate --self` for a planner and for a session whose name can't be worked out, against
// test-support/rotate-fixture.mjs's throwaway repo and stub claude (split from rotate-self.test.mjs).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import {
  finish,
  git,
  promptOf,
  rotateSelfLane,
  rotateSelfLanes,
  settingsOf,
  shown,
  until,
} from "./test-support/rotate-fixture.mjs";

rotateSelfLanes();
// A lane's tests run in order, beside the other lanes (rotateSelfLane), each with twice the usual limit.
const inOrder = { concurrent: false, timeout: scaledWait(BASE.testTimeout * 2) };

describe("lane: planners and an unnamed session", { concurrent: true }, () => {
  const {
    briefFile,
    loops,
    main,
    newArgs,
    record,
    root,
    rotatedInto,
    scripts,
    selfSession,
    start,
    state,
    stateFile,
    stubPid,
    wt,
  } = rotateSelfLane();

  describe("a planner, and a session whose name can't be worked out", inOrder, () => {
    describe("a planner (RISA-1395)", () => {
      const planDir = () => join(loops, "plan-w");
      beforeEach(() => {
        if (!existsSync(planDir())) git(main, "worktree", "add", "-q", "-b", "plan/w", planDir(), "dev");
      });

      it("ends the plan session and opens a fresh (not resumed) planner of the same topic", async () => {
        const old = await selfSession("plan-w", { cwd: planDir() });
        expect(old.code).toBe("0");
        expect(old.out).toContain(
          `Rotating plan-w: pid ${old.pid} (the calling session): a new planner of w opens`,
        );
        const line = (await rotatedInto("plan-w")).split("\n")[0] ?? "";
        expect(line).toMatch(
          new RegExp(
            `^rotate-into line: cd ${planDir()} && ${scripts("sessions/rotate-into.sh")} plan-w ${old.pid} --waiter \\d+$`,
          ),
        );
        expect((await old.s.done).code).toBe(143);
        expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
        const fresh = record("plan-w");
        expect(fresh).toMatchObject({
          kind: "plan",
          topic: "w",
          model: "sonnet",
          dir: planDir(),
          headless: "true",
        });
        expect(fresh.pid).not.toBe(old.pid);
        expect(fresh).not.toHaveProperty("rotating");
        const args = newArgs();
        expect(settingsOf(args)).toMatchObject({ disableClaudeAiConnectors: true });
        const at = args.indexOf("--permission-mode");
        expect(args.slice(at, at + 6)).toEqual([
          "--permission-mode",
          "auto",
          "--model",
          "sonnet",
          "--remote-control",
          shown("plan-w", "plan", "plan-w"),
        ]);
        // Fresh: the planning prompt, never a resume of the old conversation.
        expect(args).not.toContain("--continue");
        expect(args).not.toContain("--resume");
        const prompt = promptOf(args);
        expect(prompt.startsWith('You are the planning agent for "w":')).toBe(true);
        expect(prompt).not.toContain("Brief from the session before");
      });

      // Each rotation here is a dozen cold node starts (RISA-2510: three in one case outran 20 s in
      // CI): one per case, and every wait ends on its event within a load-scaled bound.
      /** P's value, or a failure naming WHAT once a scaled bound passes. */
      const within = (what, p, ms = 10_000) => {
        let timer;
        const late = new Promise((_, fail) => {
          timer = setTimeout(() => fail(new Error(`timed out waiting for ${what}`)), scaledWait(ms));
        });
        return Promise.race([p, late]).finally(() => clearTimeout(timer));
      };

      it("names the planner's own brief file for --brief-path", async () => {
        const pathRun = await selfSession("plan-w", { cwd: planDir(), args: "--brief-path" });
        expect(pathRun.out.trim()).toBe(briefFile("plan-w"));
        await within("the session's end", finish(pathRun));
      });

      it("leads the fresh planner's prompt with the brief, on the model named", async () => {
        const text = "Fictional hand-over: the slice split is decided.";
        // Beside the repo: session.sh deletes a stale brief at the session's own path as it starts.
        const file = join(root, "plan-brief.md");
        writeFileSync(file, `${text}\n`);
        const old = await selfSession("plan-w", { cwd: planDir(), args: `--brief ${file} --model haiku` });
        expect(old.code).toBe("0");
        // The rotate-into it started, on its own bound.
        await rotatedInto("plan-w", 20_000);
        await within("the old session's end", old.s.done);
        const prompt = promptOf(newArgs());
        expect(prompt.startsWith("## Brief from the session before")).toBe(true);
        // On the model it named, which the fresh one goes on with.
        expect(record("plan-w")).toMatchObject({ model: "haiku", modelBy: "asked" });
        expect(prompt.indexOf(text)).toBeLessThan(prompt.indexOf('You are the planning agent for "w":'));
        expect(existsSync(file)).toBe(false);
      });

      it("refuses --mid-wave before anything ends", async () => {
        const mid = await selfSession("plan-w", { cwd: planDir(), args: "--mid-wave" });
        expect(mid.code).toBe("1");
        expect(mid.out).toContain("--mid-wave is for an orchestrator; plan-w is a planner");
        expect(() => process.kill(mid.pid, 0)).not.toThrow();
        await within("the session's end", finish(mid));
      });
    });

    it("goes ahead with the old wording when the fresh session's name can't be worked out (RISA-1131)", async () => {
      // The namer broken in the throwaway repo; the session starts with no Remote Control name, so its
      // own start never asks it.
      const namer = scripts("sessions/session-names.ts");
      const kept = readFileSync(namer, "utf8");
      // It fails when asked for a name, in a process of its own or imported; its other exports stay,
      // since a prompt's modules load them.
      const failing =
        "export function startNamed() {\n  throw new Error('no name');\n}\nfunction startNamedKept(";
      expect(kept).toContain("export function startNamed(");
      writeFileSync(namer, kept.replace("export function startNamed(", failing));
      try {
        const s = start(
          "bash",
          [scripts("sessions/session.sh"), "prd-w", "--", "x"],
          { STUB_MODE: "self", STUB_STAY: "1", STUB_NAME: "prd-w" },
          wt,
        );
        // Ended by the rotate-into it started, once rotate --self returned.
        await until(() => existsSync(join(state, "rotate.code")));
        const old = {
          s,
          pid: stubPid(),
          out: stateFile("rotate.out"),
          code: stateFile("rotate.code").trim(),
        };
        expect(old.code, old.out).toBe("0");
        expect(old.out).toContain(`Rotating prd-w: pid ${old.pid} (from its record).`);
        expect(old.out).not.toContain("Remote Control");
        // The namer is restored only once the rotate-into it started is done, however it ends.
        const log = join(loops, ".sessions/prd-w.rotate.log");
        const out = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
        await until(() => /rotated into a fresh headless session|^rotate-into: /m.test(out()), 30_000);
        expect(out().split("\n")[0]).toMatch(
          new RegExp(
            `^rotate-into line: cd ${wt} && ${scripts("sessions/rotate-into.sh")} prd-w ${old.pid} --waiter \\d+$`,
          ),
        );
        expect((await old.s.done).code).toBe(143);
      } finally {
        writeFileSync(namer, kept);
      }
    });
  });
});
