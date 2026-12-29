// Every Claude launch has the hand (chat-hand.sh) at the seven events of a conversation, once, and the two
// guards (launch-guard.sh), beside the hooks it had: gathered and made into settings as a real launch is. Nothing is started.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { launchSettings, markForPosts, takingPosts } from "../providers/claude/settings.ts";
import { adapterFor } from "../providers/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { launchOf } from "./launch-facts.ts";
import { takesPosts } from "./posts.ts";

/** The word the hand is told at each event. */
const WORDS = {
  UserPromptSubmit: "prompt",
  PreToolUse: "ask",
  PostToolUse: "tool",
  PostToolUseFailure: "tool",
  Stop: "stop",
  StopFailure: "cut",
  Interrupt: "cut",
};
const isHand = (/** @type {any} */ h) => h.command.includes("chat-hand.sh");
/** SETTINGS' hands: each event's words, and the matchers they are under. @param {any} settings */
const hands = (settings) =>
  Object.fromEntries(
    Object.entries(settings.hooks).flatMap(([event, entries]) => {
      const words = entries.flatMap((/** @type {any} */ e) =>
        e.hooks.filter(isHand).map((/** @type {any} */ h) => / ([a-z]+) 2>/.exec(h.command)?.[1]),
      );
      return words.length ? [[event, words.join()]] : [];
    }),
  );
const isGuard = (/** @type {any} */ h) => h.command.includes("launch-guard.sh");
/** SETTINGS' guards: event, matcher and word of each. @param {any} settings */
const guards = (settings) =>
  Object.entries(settings.hooks).flatMap(([event, entries]) =>
    entries.flatMap((/** @type {any} */ e) =>
      e.hooks
        .filter(isGuard)
        .map(
          (/** @type {any} */ h) =>
            `${event} ${e.matcher} ${/launch-guard\.sh" ([a-z]+)/.exec(h.command)?.[1]}`,
        ),
    ),
  );
const GUARDS = ["PreToolUse EnterWorktree worktree", "SessionStart compact compacted"];
/** SETTINGS' hooks without the hand and the guards. @param {any} settings */
const others = (settings) =>
  Object.fromEntries(
    Object.entries(settings.hooks)
      .map(([event, entries]) => [
        event,
        entries.filter(
          (/** @type {any} */ e) => !e.hooks.some((/** @type {any} */ h) => isHand(h) || isGuard(h)),
        ),
      ])
      .filter(([, entries]) => entries.length),
  );

/** A launch of KIND, and the settings its program is given. */
function settingsOf(/** @type {string} */ kind, background = false) {
  const root = testTempDir("chat-hand-settings");
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [] }));
  const env = /** @type {any} */ (
    childEnv({ PATH: "/usr/bin:/bin", HOME: root, RISA_MACHINE_CONFIG: machine, RISA_CONFIG: FIXTURE_CONFIG })
  );
  const launch = launchOf({
    name: kind,
    kind,
    background,
    words: adapterFor(null).words(["the work"]),
    display: "shown",
    launchId: "l1",
    sessions: root,
    main: null,
    cwd: root,
    env,
  });
  const make = (/** @type {any} */ l) => launchSettings(l, env, { background });
  // What it had before the hand: made with no posts, then taking them, which never adds a hand.
  const before = takingPosts(make({ ...launch, posts: undefined }), launch.posts);
  return { root, settings: make(launch), before };
}

describe("the hand in a launch's settings", () => {
  it.each([
    ["prd", false],
    ["prd", true],
    ["slice", true],
    ["side", false],
    // No hooks of its own in a terminal: it has the recorder's.
    ["hotfix", false],
    ["coordinator", true],
  ])(
    "is there once at each event of a %s session (in the background: %s), its other hooks as they were",
    (kind, background) => {
      const { settings, before } = settingsOf(kind, background);
      expect(hands(settings)).toEqual(WORDS);
      const matchers = settings.hooks.PreToolUse.filter((/** @type {any} */ e) => e.hooks.some(isHand));
      expect(matchers.map((/** @type {any} */ e) => e.matcher)).toEqual(["AskUserQuestion"]);
      expect(hands(before)).toEqual({});
      expect(guards(settings).sort()).toEqual(GUARDS);
      expect(others(settings)).toEqual(before.hooks);
    },
  );

  it("is put in a resumed session's file that already took posts, once, in place of an older release's", () => {
    const { root, settings } = settingsOf("prd", true);
    const file = join(root, "settings.json");
    const read = () => JSON.parse(readFileSync(file, "utf8"));
    const mark = () => markForPosts(file, takesPosts());
    writeFileSync(file, JSON.stringify({ ...settings, hooks: others(settings) }));
    mark();
    expect(read()).toEqual(settings);
    mark();
    expect(read()).toEqual(settings);
    writeFileSync(
      file,
      JSON.stringify(settings)
        .replaceAll("/loops/sessions/chat-hand.sh", "-old/chat-hand.sh")
        .replaceAll("/loops/sessions/launch-guard.sh", "-old/loops/sessions/launch-guard.sh"),
    );
    mark();
    expect(read()).toEqual(settings);
  });

  it("takes an older one out of an entry it shares with another hook, which stays", () => {
    const { root, settings } = settingsOf("prd", true);
    const file = join(root, "settings.json");
    const own = { type: "command", command: "ring-the-bell" };
    const script = { matcher: "compact", hooks: [{ type: "command", command: "sh tools/launch-guard.sh" }] };
    const Stop = settings.hooks.Stop.map((/** @type {any} */ e) =>
      e.hooks.some(isHand) ? { ...e, hooks: [own, ...e.hooks] } : e,
    );
    writeFileSync(
      file,
      JSON.stringify({
        ...settings,
        hooks: { ...settings.hooks, Stop, SessionStart: [...settings.hooks.SessionStart, script] },
      }),
    );
    markForPosts(file, takesPosts());
    const marked = JSON.parse(readFileSync(file, "utf8")).hooks;
    // A project's own script of the guard's name isn't Risa's.
    expect(marked.SessionStart).toContainEqual(script);
    expect(
      guards({
        hooks: {
          SessionStart: marked.SessionStart.filter(
            (/** @type {any} */ e) => e.hooks[0].command !== script.hooks[0].command,
          ),
        },
      }),
    ).toEqual([GUARDS[1]]);
    const commands = marked.Stop.flatMap((/** @type {any} */ e) => e.hooks);
    expect(commands.filter((/** @type {any} */ h) => h.command === own.command)).toHaveLength(1);
    expect(commands.filter(isHand)).toHaveLength(1);
  });
});
