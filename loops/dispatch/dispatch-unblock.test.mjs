// The dispatcher's unblock pass (RISA-1268): `backlog unblock --tell --json` at most once
// every 10 minutes, only where the tick writes the digest (the home held here, or a project
// with no inbox); a failure is one line. And the digest's `max` counts archived items
// (RISA-1763). In-process ticks on dispatch-fixture.mjs's repo, its backlog a stub.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { digestOf } from "../fleet/fleet-digest.mjs";
import {
  calls,
  env as fixtureEnv,
  main,
  root,
  scripts,
  setClock,
  T0,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

/** A stand-in home.mjs: the home held here, AWAY elsewhere, NONE no inbox (homeTick's null). */
const homeOf = ({ away = false, none = false } = {}) => ({
  homeTick: () =>
    none
      ? null
      : {
          name: "fictional",
          me: "mac-a",
          away: away ? { fictional: "mac-b" } : {},
          unknown: [],
          lines: [],
          blocked: away ? "fictional's home isn't here" : null,
          inboxWhy: null,
          state: {},
        },
});

/** @type {NodeJS.ProcessEnv} */
let saved;
/** @type {string} */
let cwd;
beforeEach(() => {
  saved = { ...process.env };
  Object.assign(process.env, fixtureEnv);
  cwd = process.cwd();
  process.chdir(main);
});
afterEach(() => {
  process.chdir(cwd);
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

/** One tick at SECS past T0 with OPTS (fleet off unless given); its lines. */
const tickAt = async (
  /** @type {number} */ secs,
  /** @type {Record<string, any>} */ opts = {},
  extra = {},
) => {
  setClock(T0 + secs);
  const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
  const e = { ...fixtureEnv, ...extra };
  Object.assign(process.env, extra);
  return tick(pathsOf(main, e), { env: e, say: () => {}, fleet: null, home: homeOf(), ...opts }).lines;
};

describe("the unblock pass", () => {
  /** One blocked item in the backlog: the pass has something to look at. */
  beforeEach(() => {
    const items = join(root, "items-blocked.json");
    writeFileSync(
      items,
      JSON.stringify([{ id: "RISA-7", type: "task", status: "blocked", prd: "a", waits: "SAMPLE-3" }]),
    );
    process.env.STUB_ITEMS = items;
  });

  it("starts no pass with no blocked item in the backlog (RISA-3725)", async () => {
    await tickAt(0, {}, { STUB_ITEMS: "" });
    expect(calls("unblock")).toEqual([]);
  });

  it("runs once, not again inside 10 minutes, and again past them", async () => {
    await tickAt(0);
    expect(calls("unblock")).toEqual(["--tell --json"]);
    await tickAt(9 * 60);
    expect(calls("unblock")).toHaveLength(1);
    await tickAt(10 * 60);
    expect(calls("unblock")).toHaveLength(2);
  });

  it("logs each flip and the tell", async () => {
    const out = join(root, "unblock.json");
    writeFileSync(
      out,
      JSON.stringify({
        dryRun: false,
        items: [
          {
            id: "RISA-7",
            waits: "SAMPLE-3",
            state: "met",
            flipped: true,
            note: "unblocked: SAMPLE-3 landed",
          },
          { id: "RISA-8", waits: "SAMPLE-9", state: "open", flipped: false, note: null },
        ],
        warning: "no fleet digest names OTHER",
        told: "sent m1 to fictional (this machine)",
      }),
    );
    const lines = await tickAt(0, {}, { STUB_UNBLOCK: out });
    expect(lines).toContain("unblock: RISA-7 unblocked: SAMPLE-3 landed");
    expect(lines.join("\n")).not.toContain("RISA-8");
    expect(lines).toContain("unblock: no fleet digest names OTHER");
    expect(lines).toContain("unblock: sent m1 to fictional (this machine)");
  });

  it("a failing pass is one line and the tick finishes", async () => {
    const lines = await tickAt(0, {}, { STUB_UNBLOCK_FAIL: "1" });
    expect(lines.filter((l) => l.startsWith("unblock:"))).toEqual([
      "unblock: failed (exit 1): the backlog is locked",
    ]);
    expect(lines.some((l) => /^(next|nothing|start|wait)/.test(l))).toBe(true);
    // Stamped all the same: the next tick inside 10 minutes doesn't retry.
    await tickAt(60);
    expect(calls("unblock")).toHaveLength(1);
  });

  it("a dry-run tick passes --dry-run and stamps nothing", async () => {
    const out = join(root, "unblock-dry.json");
    writeFileSync(
      out,
      JSON.stringify({
        dryRun: true,
        items: [{ id: "RISA-7", state: "dropped", flipped: false, note: "unblocked: SAMPLE-3 was dropped" }],
        warning: null,
        told: null,
      }),
    );
    const lines = await tickAt(0, { dryRun: true }, { STUB_UNBLOCK: out });
    expect(calls("unblock")).toEqual(["--tell --json --dry-run"]);
    expect(lines).toContain("unblock: RISA-7 would unblock: SAMPLE-3 was dropped");
    await tickAt(60, { dryRun: true });
    expect(calls("unblock")).toHaveLength(2);
  });

  it("runs no pass where the project's home is another machine's", async () => {
    await tickAt(0, { home: homeOf({ away: true }) });
    expect(calls("unblock")).toEqual([]);
  });

  it("runs for a project with no inbox", async () => {
    await tickAt(0, { home: homeOf({ none: true }) });
    expect(calls("unblock")).toEqual(["--tell --json"]);
  });
});

describe("the digest's max (RISA-1763)", () => {
  it("an archived highest id sets max; the list keeps only list --json's rows", async () => {
    const items = join(root, "items-all.json");
    writeFileSync(
      items,
      JSON.stringify([
        { id: "B-5", type: "task", status: "triaged", prd: "a", title: "Open" },
        { id: "B-6", type: "task", status: "live", prd: "a", title: "Live" },
        { id: "B-9", type: "task", status: "landed", prd: "a", title: "Gone", archived: true },
      ]),
    );
    /** @type {any[]} */
    const built = [];
    const fleet = {
      targetOf: () => ({ store: { write: () => null }, project: "fictional" }),
      charterOf: () => null,
      digestOf,
      digestStep: (/** @type {any} */ o) => {
        built.push(o.build());
        return { lines: [], state: { at: o.now } };
      },
    };
    await tickAt(0, { fleet }, { STUB_ITEMS: items });
    expect(built).toHaveLength(1);
    expect(built[0].items.max).toBe(9);
    expect(built[0].items.list.map((/** @type {any} */ i) => i.id)).toEqual(["B-5"]);
  });
});
