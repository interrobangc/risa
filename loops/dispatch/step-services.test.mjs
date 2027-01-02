// The services step (step-services.ts, RISA-6403): each HEAD is settled once, kept in the dispatcher's state.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { lineWith } from "../test-support/line-with.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { servicesStep } from "./step-services.ts";

it("keeps the HEAD it settled, hands it on at the next tick, and leaves the state alone when there is nothing to do", () => {
  const root = testTempDir("step-services-");
  const state = join(root, ".loops", "dispatch.json");
  mkdirSync(dirname(state), { recursive: true });
  /** @type {(string | undefined)[]} */
  const asked = [];
  /** @type {string[]} */
  const said = [];
  const tick = (/** @type {{ head: string, said: string } | null} */ answer) =>
    servicesStep.step(
      /** @type {any} */ ({ p: { main: root, state }, env: process.env, mode: {} }),
      { restart: (at) => (asked.push(at.asked), answer) },
      (l) => void said.push(l),
    );
  tick({ head: "abc", said: "restarting web" });
  tick(null);
  tick({ head: "def", said: "" });
  expect(asked).toEqual([undefined, "abc", "abc"]);
  expect(said).toEqual([lineWith("restarting web")]);
  expect(JSON.parse(readFileSync(state, "utf8")).servicesOn).toBe("def");
});
