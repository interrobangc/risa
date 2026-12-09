// A dispatch tick's process table and lander child (RISA-3006): one `ps -A` a tick however many
// steps read it, and no lander tick child with no marker and no running mark. On
// dispatch-fixture.mjs's throwaway repo, with a stand-in ps and lander.ts. All fictional.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  T0,
  calls,
  deadRecord,
  env,
  loops,
  ok,
  root,
  scripts,
  useDispatchRepo,
} from "../dispatch-fixture.mjs";
import { tickProcesses } from "./facts.ts";

useDispatchRepo();

// A ps that records its arguments in $STUB_STATE/ps.calls, then runs the real one.
let psBin = "";
beforeAll(() => {
  const real = (process.env.PATH ?? "")
    .split(":")
    .map((d) => join(d, "ps"))
    .find((f) => existsSync(f));
  psBin = join(root, "ps-bin");
  mkdirSync(psBin);
  writeFileSync(join(psBin, "ps"), `#!/bin/sh\necho "$*" >> "$STUB_STATE/ps.calls"\nexec ${real} "$@"\n`);
  chmodSync(join(psBin, "ps"), 0o755);
});

// A stand-in lander.ts: records its arguments.
const LANDER_STUB = `import { appendFileSync } from "node:fs";
appendFileSync(process.env.STUB_STATE + "/lander.calls", process.argv.slice(2).join(" ") + "\\n");
`;

describe("tickProcesses", () => {
  it("reads once and hands every later call the same table, or the same failure", () => {
    let reads = 0;
    const table = new Map([[7, { ppid: 1, args: "oven" }]]);
    const processes = tickProcesses(() => (reads++, table));
    expect([processes(), processes()]).toEqual([table, table]);
    expect(reads).toBe(1);

    let fails = 0;
    const refused = tickProcesses(() => {
      fails++;
      throw new Error("ps refused");
    });
    expect(() => refused()).toThrow("ps refused");
    expect(() => refused()).toThrow("ps refused");
    expect(fails).toBe(1);
  });
});

describe("a dispatch tick", () => {
  it("runs ps -A once, though the keep-alive, the requests and the finish all read the table", () => {
    // RISA_PROCESS_FILE unset: the keep-alive and the requests read the real table, as on a machine.
    ok(["--once"], { PATH: `${psBin}:${env.PATH}`, RISA_PROCESS_FILE: "" });
    expect(calls("ps").filter((l) => l.split(" ").includes("-A"))).toHaveLength(1);
  });

  it("spawns no lander child with no marker and no running mark; one with a marker or a mark", () => {
    writeFileSync(scripts("dispatch/lander.ts"), LANDER_STUB);
    ok();
    expect(calls("lander")).toEqual([]);

    const marker = join(loops, ".lander", "crust.json");
    mkdirSync(join(loops, ".lander"), { recursive: true });
    writeFileSync(
      marker,
      JSON.stringify({ topic: "crust", wave: 1, startedAt: new Date(T0 * 1000).toISOString() }),
    );
    ok();
    expect(calls("lander")).toEqual(["tick --drain normal"]);
    rmSync(marker);

    deadRecord("prd-crust", { kind: "prd", topic: "crust", lander: "running" });
    ok();
    expect(calls("lander")).toHaveLength(2);
  });
});
