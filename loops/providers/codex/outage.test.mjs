// Which failed runs say Codex itself is out (outage.ts). The lines are 0.177.4's own, from runs against a
// stub API that answered each error.
import { expect, it } from "vitest";
import { codexOutage } from "./outage.ts";

const RUN = "OpenAI Codex v0.177.4\n--------\nuser\nsay hi\n";
const twice = (/** @type {string} */ line) => `${RUN}ERROR: ${line}\nERROR: ${line}\n`;

it.each([
  twice(
    "You\u2019ve hit your usage limit. Visit https://chatgpt.com/settings/usage or try again at 9:40 AM.",
  ),
  twice("Quota exceeded. Check your plan and billing details."),
  twice("You hit your spend cap set in your workspace."),
  twice("To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus."),
  twice("unexpected status 401 Unauthorized: Unauthorized, url: http://127.0.0.1:1/v1/responses"),
  "Reading additional input from stdin...\nError: Not logged in. Run `codex login` or set CODEX_API_KEY.\n",
])("is out: %s", (said) => {
  expect(codexOutage(said)).toBeTruthy();
});

it.each([
  ["a throttled run", twice("exceeded retry limit, last status: 429 Too Many Requests")],
  [
    "a busy service",
    twice("We\u2019re currently experiencing high demand, which may cause temporary errors."),
  ],
  [
    "a run that quotes the words",
    `${RUN}say "You\u2019ve hit your usage limit"\nERROR: stream disconnected\n`,
  ],
  ["the words far above the end", `${twice("Quota exceeded.")}one\ntwo\nthree\nERROR: stream disconnected\n`],
  ["nothing said", ""],
])("isn't out on %s", (_what, said) => {
  expect(codexOutage(said)).toBeNull();
});
