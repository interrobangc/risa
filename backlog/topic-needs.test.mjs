// What the list of topics says under a marked row (topic-needs.ts, RISA-6299), on files, with a fleet handed in.
// The machines (galley, pantry) and the topics are fictional.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { inProcess } from "../loops/test-support/in-process.ts";
import { removeTemp, runShort, tempDir } from "../loops/test-support/test-temp.mjs";
import { runBacklog } from "./door.ts";

const { inbox: _inbox, ...OWN } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
const TEXT = `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | --- | --- | --- | --- |
| \`jam\` | needs-ios-build, needs-iphone | — | — | marked |
| \`tea\` | on-pantry | — | — | kept |
| \`rye\` | — | — | — | plain |
| \`old\` | done, needs-safari | — | — | done |

## Items
`;

/** @type {string} */ let main;
/** @type {number} */ let asked;
/** `backlog ARGV` with what the fleet offers: TAGS by machine, or why it can't be told. */
const run = async (
  /** @type {string[]} */ argv,
  /** @type {Record<string, string[]>} */ tags,
  /** @type {string | null} */ unread = null,
) => {
  const env = { ...process.env, RISA_CONFIG: join(main, "risa.json"), BACKLOG_PICKUP: "off" };
  asked = 0;
  const offering = () => {
    asked++;
    return {
      offers: (/** @type {string} */ need) => ({
        machines: Object.keys(tags).filter((m) => tags[m]?.includes(need)),
        unread,
      }),
      works: (/** @type {string} */ m) => m in tags || (unread === null ? false : { unread }),
    };
  };
  const orderItems = () => ({ items: new Map(), unread: [] });
  const config = loadConfig({ path: join(main, "risa.json"), env });
  const r = await inProcess(
    async () => (await runBacklog({ config, argv, env, here: main, orderItems, offering })).end(),
    { env, cwd: main },
  );
  expect(r.status).toBe(0);
  return r.stdout;
};

beforeAll(() => {
  main = realpathSync(tempDir("topic-needs-"));
  writeFileSync(join(main, "risa.json"), JSON.stringify(OWN));
  mkdirSync(join(main, "plans"), { recursive: true });
  writeFileSync(join(main, OWN.paths.backlog), TEXT);
  const git = (/** @type {string[]} */ ...a) =>
    expect(
      runShort("git", ["-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]).status,
    ).toBe(0);
  git("init", "-q", "-b", "dev");
  git("add", ".");
  git("commit", "-q", "-m", "init");
});

afterAll(() => removeTemp(main));

/** The lines of OUT indented under TOPIC's. */
const under = (/** @type {string} */ out, /** @type {string} */ topic) => {
  const lines = out.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${topic} `));
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => !l.startsWith("  "));
  return rest.slice(0, end < 0 ? undefined : end);
};

describe("the lines under a marked row", () => {
  it("name who offers each need, or say the topic waits; asked once, and nothing under a plain or done row", async () => {
    const out = await run(["prd", "list", "--all"], { galley: [], pantry: ["ios-build"] });
    const [ios, phone, ...rest] = under(out, "jam");
    expect(ios).toContain("pantry");
    expect(ios).not.toContain("waits");
    expect(phone).toMatch(/iphone.*waits/);
    expect(rest).toEqual([]);
    expect(under(out, "rye")).toEqual([]);
    expect(under(out, "old")).toEqual([]);
    expect(asked).toBe(1);
  });

  it("say that a topic waits whose needs no one machine offers together", async () => {
    const apart = await run(["prd", "list"], { galley: ["iphone"], pantry: ["ios-build"] });
    expect(under(apart, "jam")).toHaveLength(3);
    expect(under(apart, "jam")[2]).toContain("waits");
    const both = await run(["prd", "list"], { galley: ["iphone", "ios-build"], pantry: ["ios-build"] });
    expect(under(both, "jam")).toHaveLength(2);
  });

  it("say that it can't be told while the machines can't be read", async () => {
    const out = await run(["prd", "list"], {}, "the hub is out");
    const lines = [...under(out, "jam"), ...under(out, "tea")];
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line).toContain("the hub is out");
  });

  it("name the machine a row is kept for, and how to let it go when that one isn't working here", async () => {
    const on = under(await run(["prd", "show", "tea"], { pantry: [] }), "tea").join("\n");
    expect(on).toContain("kept for pantry");
    expect(on).not.toContain("flags-=");
    const off = under(await run(["prd", "show", "tea"], { galley: [] }), "tea").join("\n");
    expect(off).toContain("prd set tea flags-=on-pantry");
  });

  it("ask nothing when no row shown is marked, and never for --json, which has the flags", async () => {
    await run(["prd", "show", "rye"], {});
    expect(asked).toBe(0);
    const rows = JSON.parse(await run(["prd", "list", "--json"], {}));
    expect(asked).toBe(0);
    expect(rows.find((/** @type {any} */ r) => r.topic === "jam").flags).toEqual([
      "needs-ios-build",
      "needs-iphone",
    ]);
  });
});
