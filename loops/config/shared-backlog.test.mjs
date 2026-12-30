// Whether a project shares the main backlog chat (shared-backlog.ts): the key, and each thing it needs.
import { describe, expect, it } from "vitest";
import { sharedBacklog } from "./shared-backlog.ts";

const store = (/** @type {string} */ name) => ({ repo: "/srv/store", file: `${name}.md` });
const oven = {
  path: "/srv/oven",
  config: { name: "oven", inbox: store("oven-works"), tool: { self: true } },
};
const mill = { path: "/srv/mill", config: { name: "mill", inbox: store("mill") } };
const ready = {
  config: { name: "bakery", inbox: store("bakery"), backlog: { shared: true } },
  hub: true,
  repos: [mill, oven],
  onHub: true,
};

describe("sharedBacklog", () => {
  it("is on with all it needs, naming the main project by its store name", () => {
    expect(sharedBacklog(ready)).toEqual({ on: true, main: "oven-works" });
  });

  it("is off, with nothing to say, while the key is off or absent", () => {
    for (const backlog of [{}, { shared: false }, undefined])
      expect(sharedBacklog({ ...ready, config: { ...ready.config, backlog } })).toEqual({ on: false });
  });

  it("counts as off, saying which need is missing", () => {
    const missing = /** @type {[any, RegExp][]} */ ([
      [{ hub: false }, /hub/],
      [{ config: /** @type {any} */ ({ name: "bakery", backlog: { shared: true } }) }, /inbox/],
      [{ onHub: false }, /questions and its mail/],
      [{ repos: [mill] }, /tool\.self/],
      [{ repos: [{ ...oven, config: { ...oven.config, inbox: undefined } }] }, /oven has no inbox store/],
      [{ repos: [{ ...oven, config: { ...oven.config, inbox: { repo: "/srv/other" } } }] }, /another one/],
    ]);
    for (const [over, why] of missing)
      expect(sharedBacklog({ ...ready, ...over })).toEqual({ on: false, why: expect.stringMatching(why) });
  });
});
