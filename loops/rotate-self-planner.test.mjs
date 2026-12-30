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
    seededSession,
    stateFile,
    wt,
  } = rotateSelfLane();

  describe("a planner, and a session whose name can't be worked out", inOrder, () => {
    describe("a planner (RISA-1395)", () => {
      const planDir = () => join(loops, "plan-w");
      beforeEach(() => {
        if (!existsSync(planDir())) git(main, "worktree", "add", "-q", "-b", "plan/w", planDir(), "dev");
      });

      // The rotation here is a dozen cold node starts (RISA-2510): every wait ends on its event within a load-scaled bound.
      /** P's value, or a failure naming WHAT once a scaled bound passes. */
      const within = (what, p, ms = 10_000) => {
        let timer;
        const late = new Promise((_, fail) => {
          timer = setTimeout(() => fail(new Error(`timed out waiting for ${what}`)), scaledWait(ms));
        });
        return Promise.race([p, late]).finally(() => clearTimeout(timer));
      };

      /** plan-w's live session, running rotate --self with ARGS. */
      const planner = (args) =>
        seededSession(
          "plan-w",
          { kind: "plan", topic: "w", model: "sonnet", remote: "plan-w" },
          { dir: planDir(), args },
        );

      it("ends the plan session and opens a fresh (not resumed) planner of the same topic, the brief leading its prompt, on the model named", async () => {
        const text = "Fictional hand-over: the slice split is decided.";
        // Beside the repo: session.sh deletes a stale brief at the session's own path as it starts.
        const file = join(root, "plan-brief.md");
        writeFileSync(file, `${text}\n`);
        const old = await planner(`--brief ${file} --model haiku`);
        expect(old.code).toBe("0");
        expect(old.out).toContain(
          `Rotating plan-w: pid ${old.pid} (the calling session), with a brief: a new planner of w opens`,
        );
        const line = (await rotatedInto("plan-w", 20_000)).split("\n")[0] ?? "";
        expect(line).toMatch(
          new RegExp(
            `^rotate-into line: cd ${planDir()} && ${scripts("sessions/rotate-into.sh")} plan-w ${old.pid} --model haiku --brief ${file} --waiter \\d+$`,
          ),
        );
        expect(await within("the old session's end", old.s.done)).toMatchObject({ code: 143 });
        expect(JSON.parse(stateFile("record-at-term"))).toMatchObject({ pid: old.pid, rotating: true });
        const fresh = record("plan-w");
        expect(fresh).toMatchObject({
          kind: "plan",
          topic: "w",
          // The model it named, which the fresh one goes on with.
          model: "haiku",
          modelBy: "asked",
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
          "haiku",
          "--remote-control",
          shown("plan-w", "plan", "plan-w"),
        ]);
        // Fresh: the planning prompt, never a resume of the old conversation.
        expect(args).not.toContain("--continue");
        expect(args).not.toContain("--resume");
        const prompt = promptOf(args);
        expect(prompt.startsWith("## Brief from the session before")).toBe(true);
        expect(prompt.indexOf(text)).toBeGreaterThan(-1);
        expect(prompt.indexOf(text)).toBeLessThan(prompt.indexOf('You are the planning agent for "w":'));
        expect(existsSync(file)).toBe(false);
      });

      it("names the planner's own brief file for --brief-path", async () => {
        const pathRun = await planner("--brief-path");
        expect(pathRun.out.trim()).toBe(briefFile("plan-w"));
        await within("the session's end", finish(pathRun));
      });

      it("refuses --mid-wave before anything ends", async () => {
        const mid = await planner("--mid-wave");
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
      // Only what rotate --self does is asked: this rotate-into marks the record and ends nothing.
      const into = scripts("sessions/rotate-into.sh");
      const realInto = readFileSync(into, "utf8");
      writeFileSync(
        into,
        `#!/usr/bin/env bash
"$NODE" ${scripts("sessions/sessions.ts")} set "$1" rotating=true
echo "$1 rotated into a fresh headless session (stubbed)"
`,
      );
      try {
        const old = await seededSession("prd-w", { kind: "prd", topic: "w" }, { dir: wt, args: "" });
        expect(old.code, old.out).toBe("0");
        expect(old.out).toContain(`Rotating prd-w: pid ${old.pid} (from its record).`);
        expect(old.out).not.toContain("Remote Control");
        expect((await rotatedInto("prd-w")).split("\n")[0]).toMatch(
          new RegExp(`^rotate-into line: cd ${wt} && ${into} prd-w ${old.pid} --waiter \\d+$`),
        );
        await finish(old);
      } finally {
        writeFileSync(namer, kept);
        writeFileSync(into, realInto);
      }
    });
  });
});
