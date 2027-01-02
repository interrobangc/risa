// The boot time the watchdog's decision reads, by each system's own word of it (watchdog-facts.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootTime } from "./watchdog-facts.ts";
import { decide } from "./watchdog-rules.ts";

const BOOT_S = 1_798_000_000;
const never = () => {
  throw new Error("not to be read here");
};
const gone = () => {
  throw new Error("ENOENT: no such file");
};
const linux = (stat) => ({ platform: "linux", stat, sysctl: never });
const STAT = `cpu  12 0 34 5678\nintr 99 1 2\nctxt 1234\nbtime ${BOOT_S}\nprocesses 42\n`;

afterEach(() => vi.restoreAllMocks());

describe("the last boot", () => {
  it("is btime's on Linux", () => {
    expect(
      bootTime(
        {},
        linux(() => STAT),
      ),
    ).toBe(BOOT_S * 1000);
  });

  it("is unknown on Linux without the line or the file, and says so once", () => {
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(
      bootTime(
        {},
        linux(() => "cpu  1 2 3\n"),
      ),
    ).toBeNull();
    expect(bootTime({}, linux(gone))).toBeNull();
    expect(said).toHaveBeenCalledTimes(2);
  });

  it("is RISA_BOOT_TIME's where that is set, with nothing read", () => {
    expect(bootTime({ RISA_BOOT_TIME: "1700000000" }, linux(never))).toBe(1_700_000_000_000);
  });

  it("is sysctl's on a Mac", () => {
    const sysctl = () => `{ sec = ${BOOT_S}, usec = 5 } Tue Dec 22 2026\n`;
    expect(bootTime({}, { platform: "darwin", stat: never, sysctl })).toBe(BOOT_S * 1000);
  });
});

describe("a project taken down on Linux", () => {
  const at = (s) => new Date(s * 1000).toISOString();
  const decided = (downAt) =>
    decide({
      now: (BOOT_S + 3600) * 1000,
      bootAt: bootTime(
        {},
        linux(() => STAT),
      ),
      stayDown: null,
      downRecord: { at: at(downAt) },
      dispatcher: { lock: "none", pid: null, paused: null },
      intent: false,
      recover: { running: false, pid: null },
      sessions: [],
      usage: { limited: false, why: "" },
      state: {},
    }).action;

  it("comes back when the machine restarted since, and stays down when it didn't", () => {
    expect(decided(BOOT_S - 600)).toBe("recover");
    expect(decided(BOOT_S + 600)).toBe("nothing");
  });
});
