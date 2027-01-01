// The needs and what a machine offers (machine-needs, RISA-6299), on faked machines.
import { describe, expect, it } from "vitest";
import { isOnFlag, needsIn, offersOf, onlyOn, probeHere } from "./machine-needs.ts";

/** @param {string} platform @param {string[]} paths @param {Record<string, string>} [links] */
const machine = (platform, paths, links = {}) => ({
  platform,
  home: "/home/sam",
  exists: (/** @type {string} */ p) => paths.includes(p),
  link: (/** @type {string} */ p) => links[p] ?? null,
});
const XCODE = "/Applications/Xcode.app";
const SAFARI = "/usr/bin/safaridriver";
const MAC_SDK = "/home/sam/Library/Android/sdk/emulator/emulator";
const LINUX_SDK = "/home/sam/Android/Sdk/emulator/emulator";
const LINK = "/var/db/xcode_select_link";

describe("what a machine offers", () => {
  it("finds Xcode, Safari's driver and the Android emulator on a Mac, and a tag with - takes one off", () => {
    const mac = machine("darwin", [XCODE, SAFARI, MAC_SDK]);
    expect(offersOf([], mac).sort()).toEqual(["android", "ios-build", "safari"]);
    expect(offersOf(["-ios-build"], mac).sort()).toEqual(["android", "safari"]);
  });

  it("finds only the emulator on Linux, whatever else is there", () => {
    expect(offersOf([], machine("linux", [XCODE, SAFARI, LINUX_SDK]))).toEqual(["android"]);
  });

  it("finds an Xcode kept elsewhere by xcode-select's link, and not the command line tools", () => {
    const beta = "/Applications/Xcode-beta.app";
    const on = (/** @type {string} */ to) => machine("darwin", [beta], { [LINK]: to });
    expect(offersOf([], on(`${beta}/Contents/Developer`))).toEqual(["ios-build"]);
    expect(offersOf([], on("/Library/Developer/CommandLineTools"))).toEqual([]);
    // A link left behind by an Xcode since removed.
    expect(offersOf([], on(`${XCODE}/Contents/Developer`))).toEqual([]);
  });

  it("offers the phone, local models and any other tag only as set by hand, each once", () => {
    const mac = machine("darwin", [SAFARI]);
    expect(offersOf([], mac)).toEqual(["safari"]);
    expect(offersOf(["iphone", "local-ai", "stack", "safari"], mac)).toEqual([
      "iphone",
      "local-ai",
      "stack",
      "safari",
    ]);
  });

  it("looks for nothing when the probe is off", () => {
    expect(probeHere({ RISA_MACHINE_PROBE: "off" })).toBeNull();
    expect(offersOf(["iphone"], null)).toEqual(["iphone"]);
  });
});

describe("what a row's flags name", () => {
  it("gives the needs by id, and passes other flags over", () => {
    expect(needsIn(["standing", "needs-safari", "needs-ios-build", "needs-x", "hold"])).toEqual([
      "ios-build",
      "safari",
    ]);
  });

  it("gives the machine a row is kept for", () => {
    expect(onlyOn(["hold", "on-mac-a.local"])).toBe("mac-a.local");
    expect(onlyOn(["hold", "no-card-wait"])).toBeNull();
    expect(isOnFlag("on-")).toBe(false);
    expect(isOnFlag("on-a b")).toBe(false);
  });
});
