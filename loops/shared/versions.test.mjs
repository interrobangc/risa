// A release's version (versions.ts): its shape, and a project's newest release by it.
import { expect, it } from "vitest";
import { isReleaseVersion, newestOf } from "./versions.ts";

const rel = (/** @type {string} */ project, /** @type {string} */ version, safe = false) => ({
  project,
  version,
  safe,
});

it("isReleaseVersion takes 1.2.3 with a pre-release or build part, and nothing looser", () => {
  expect(["1.2.3", "0.10.0-rc.1", "1.0.0+b2"].filter((v) => !isReleaseVersion(v))).toEqual([]);
  expect(["v1.2.3", "1.2", "latest", "1.2.3 ", ""].filter(isReleaseVersion)).toEqual([]);
});

it("newestOf orders 0.10.0 above 0.9.1, per project, and is null with none", () => {
  const releases = [rel("bakery", "0.10.0"), rel("bakery", "0.9.1"), rel("pantry", "1.0.0")];
  expect(newestOf("bakery", releases)?.version).toBe("0.10.0");
  expect(newestOf("pantry", releases)?.version).toBe("1.0.0");
  expect(newestOf("cellar", releases)).toBeNull();
});

it("newestOf skips a newer release its test doesn't pass", () => {
  const releases = [rel("bakery", "0.2.0", true), rel("bakery", "0.3.0"), rel("bakery", "0.1.0", true)];
  expect(newestOf("bakery", releases, (r) => r.safe)?.version).toBe("0.2.0");
  expect(newestOf("bakery", [rel("bakery", "0.3.0")], (r) => r.safe)).toBeNull();
});
