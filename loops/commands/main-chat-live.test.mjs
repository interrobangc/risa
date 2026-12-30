// Who relays a question of a project that shares the main backlog chat (main-chat-live.ts), by the presence facts a
// fake hub gives, and what the filing and `asks --go-between` make of it. All projects are fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hubCall } from "../store/hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { goBetweenAttending, goBetweenWord } from "./ask-facts.ts";
import { mainChatLive } from "./main-chat-live.ts";
import { sharedOf } from "./shared-facts.ts";

vi.mock("./shared-facts.ts", () => ({ sharedOf: vi.fn() }));
vi.mock("../store/hub.ts", async (real) => ({ .../** @type {any} */ (await real()), hubCall: vi.fn() }));

/** @type {string} */ let asks;
const presence = (/** @type {string} */ store, /** @type {string} */ session) => ({
  kind: "presence",
  key: `checkout-of-${store}/${session}`,
  fact: { project: `checkout-of-${store}`, store, session },
});
const hubGives = (/** @type {any[]} */ ...rows) => vi.mocked(hubCall).mockReturnValue({ ready: true, rows });
/** This checkout's own backlog session, live by this test's pid. */
const ownLive = () => {
  const dir = join(asks, "..", ".sessions");
  mkdirSync(dir, { recursive: true });
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  writeFileSync(join(dir, "backlog.json"), JSON.stringify({ kind: "backlog", pid: process.pid, started }));
};

beforeEach(() => {
  asks = join(testTempDir("main-chat-"), ".loops", ".asks");
  vi.mocked(sharedOf).mockReturnValue({ on: true, main: "oven" });
  vi.mocked(hubCall).mockReset();
});

describe("in a project that shares the chat", () => {
  it("the main project's backlog session present on the hub is the go-between", () => {
    hubGives(presence("mill", "backlog"), presence("oven", "backlog"));
    expect(goBetweenAttending(asks)).toBe(true);
    expect(goBetweenWord(asks)).toBe("live");
  });

  it("an extra chat, another session or another project's isn't, nor is a session of its own", () => {
    ownLive();
    hubGives(presence("oven", "backlog-2"), presence("oven", "coordinator"), presence("mill", "backlog"));
    expect(goBetweenAttending(asks)).toBe(false);
    expect(goBetweenWord(asks)).toBe("away");
  });

  it("nobody is there with the hub down or older", () => {
    vi.mocked(hubCall).mockImplementation(() => {
      throw new Error("the hub doesn't answer");
    });
    expect(mainChatLive("oven")).toBe(false);
    expect(mainChatLive("oven", { hub: () => ({ ready: false, rows: [] }) })).toBe(false);
    expect(goBetweenWord(asks)).toBe("away");
  });
});

it("a project that doesn't share goes by its own records, the hub not asked", () => {
  vi.mocked(sharedOf).mockReturnValue({ on: false });
  expect([goBetweenAttending(asks), goBetweenWord(asks)]).toEqual([false, "none"]);
  ownLive();
  expect([goBetweenAttending(asks), goBetweenWord(asks)]).toEqual([true, "live"]);
  expect(hubCall).not.toHaveBeenCalled();
});
