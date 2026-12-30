// Tests only: the move's fixture (backlog-to-hub*.test.mjs). A fictional project whose
// backlog and archive are in the inbox store moves to an empty hub, each test's own
// (freshHub: a database on the test Postgres). moveToHub runs in this process on the real
// hub (hubCall) and on fakes that wrap it for the failures; a backlog command runs as a child.
//
// useToHubFixture() registers the file's hooks.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";
import { FIXTURE_CONFIG } from "../../loops/test-support/config-fixture.mjs";
import { loadConfig } from "../../loops/config/config.ts";
import { hubCall } from "../../loops/store/hub.ts";
import { freshHub } from "../../loops/test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir } from "../../loops/test-support/test-temp.mjs";
import { rowsOf } from "../storage/confirm.ts";
import { hashOf } from "../storage/frozen.ts";
import { normal, toTexts } from "../storage/rows.ts";
import { ON_HUB } from "../storage/store-home.ts";
import { moveToHub } from "./backlog-to-hub.ts";
import * as fmt from "../items.ts";
import { storeFor } from "../../loops/store/private-store-write.ts";
import { hubInProcEnv } from "../test-hub-hook.mjs";
import { inProcHub } from "../test-hub-inproc.mjs";
import { FORM } from "../test-form.mjs";

export const ROOT = new URL("../..", import.meta.url).pathname;
const BACKLOG = new URL("../../loops/commands/backlog-front.ts", import.meta.url).pathname;
export const ITEM = (
  /** @type {number} */ n,
  /** @type {string} */ title,
  status = "triaged",
) => `### B-${n} · bug · ${title}

- status: ${status}
- prd: garden
- owner:
- commit:
`;
const SEED = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fixes-x\` | standing | — | — | standing fixes |
| \`garden\` | — | — | \`beds/\` | the garden beds |

## Items

${ITEM(1, "Gate creaks in the wind")}
${ITEM(2, "Hose reel jams")}
- 2026-11-02 (keeper): the spring is bent
`;
export const BACKLOG_FILE = "sample/backlog.md";
export const ARCHIVE_FILE = "sample/backlog-archive.md";
export const SWITCH = `sample/${ON_HUB}`;
export const OK = {
  running: "9.9.9",
  digests: { sample: { machine: "shed-mac", running: "9.9.9" } },
  machines: [],
};

/** @param {string} cwd @param {string[]} args */
export function git(cwd, ...args) {
  const r = runGroup("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
}

/** @type {string} */ export let root;
/** @type {string} this test's hub */ let hub;
/** @type {() => Promise<void>} */ let dropHub;
/** @type {{ backlog: string, archive: string }} */ export let texts;
/** @type {{ base: string, dir: string, remote: string, config: string, clones: string }} */
export let side;

const hubUrl = () => hub;
/** The in-process environment: this checkout's clone of the store, the test's hub. */
export const envOf = (/** @type {Record<string, string>} */ over = {}) => ({
  ...process.env,
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
  RISA_INBOX_STORE_BACKOFF_MS: "0",
  RISA_MACHINE_CONFIG: join(root, "machine.json"),
  RISA_MACHINE_NAME: "shed-mac",
  RISA_CONFIG: side.config,
  RISA_INBOX_STORE: side.clones,
  RISA_HUB_URL: hubUrl(),
  ...hubInProcEnv(),
  ...over,
});
export const config = () => loadConfig({ path: side.config, env: envOf() }).config;
/** The real hub, as the move calls it. */
export const real = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hubUrl() } });
export const state = (project = "sample") => real("backlog.state", { project });
export const hubIds = () =>
  real("backlog.read", { project: "sample", archived: true }).items.map((/** @type {any} */ x) => x.id);
/** The store as another machine's clone sees it. */
export const elsewhere = () =>
  storeFor(side.remote, { env: { RISA_INBOX_STORE: join(side.base, "other-clones") } });
export const tipOf = (/** @type {string} */ file) => elsewhere().read(file);
export const quiet = { log: () => {} };
/** OK's release facts, but OPTS's, as the move is handed them. */
export const releasesOf = (/** @type {Record<string, any>} */ opts = {}) => {
  const { running, digests, machines } = { ...OK, ...opts };
  return { running: () => running, digests: () => digests, machines: () => machines };
};
/** moveToHub in this process, OK's release facts unless OPTS says otherwise. */
export const move = (
  /** @type {Record<string, any>} */ opts = {},
  /** @type {Record<string, string>} */ env = {},
) => moveToHub(config(), { env: envOf(env), ...opts, releases: releasesOf(opts) });
/** A hub that answers as the real one, but OVERRIDE[op] first. */
export const fake =
  (/** @type {Record<string, (args: any) => any>} */ override) =>
  (/** @type {string} */ op, /** @type {any} */ args) => (override[op] ? override[op](args) : real(op, args));
/** The live hub's rows, rendered, equal the frozen files the switch on the tip names. */
export function hubIsSwitch() {
  expect(state().live).toBe(true);
  const files = { backlog: tipOf(BACKLOG_FILE), archive: tipOf(ARCHIVE_FILE) };
  const sw = JSON.parse(/** @type {string} */ (tipOf(SWITCH)));
  expect({ backlog: sw.backlog, archive: sw.archive }).toEqual({
    backlog: hashOf(files.backlog),
    archive: hashOf(files.archive),
  });
  expect(toTexts(FORM, rowsOf(real("backlog.read", { project: "sample", archived: true })))).toEqual(files);
}
/** A newer backlog on the store's tip: B-4 added. */
export const pushNewer = () =>
  elsewhere().write(
    BACKLOG_FILE,
    (t) => fmt.render(FORM, fmt.parse(FORM, `${t}\n${ITEM(4, "Moles under the lawn")}`)),
    "newer",
    quiet,
  );
/** Nothing moved: no switch on the store's tip, the project not live. */
export function notMoved() {
  expect(tipOf(SWITCH)).toBeNull();
  expect(state().live).toBe(false);
}

/** `backlog …` as a child in the project's checkout. */
export function backlog(
  /** @type {string[]} */ args,
  /** @type {Record<string, string>} */ env = {},
  cli = BACKLOG,
) {
  const r = runGroup("node", [cli, ...args], {
    cwd: side.dir,
    encoding: "utf8",
    env: { ...envOf(env), BACKLOG_BY: "keeper", BACKLOG_PICKUP: "off" },
  });
  return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
}

/** Registers the file's hooks: an in-process hub, then each test's own project, store and hub. */
export function useToHubFixture() {
  /** @type {() => void} */ let ownHub;
  /** @type {{ url: string, drop: () => Promise<void> }} the migrated hub each test's is a copy of */ let template;
  beforeAll(async () => {
    ownHub = inProcHub();
    root = realpathSync(tempDir("backlog-to-hub-"));
    template = await freshHub(join(root, "template-hub"));
    const b = fmt.parse(FORM, SEED);
    const a = fmt.parse(
      FORM,
      `${fmt.archivePreamble(FORM)}\n\n## Items\n\n${ITEM(3, "Rake the gravel path", "landed")}`,
    );
    texts = { backlog: fmt.render(FORM, b), archive: fmt.render(FORM, a) };
    expect(normal(FORM, texts)).toBe(true);
  });
  afterAll(async () => {
    ownHub?.();
    await template?.drop();
    removeTemp(root);
  });

  beforeEach(async () => {
    const base = join(root, `t-${Math.random().toString(36).slice(2, 8)}`);
    mkdirSync(base);
    ({ url: hub, drop: dropHub } = await freshHub(join(base, "hub"), undefined, { template: template.url }));
    const remote = join(base, "store.git");
    git(base, "init", "-q", "--bare", remote);
    const dir = join(base, "sample");
    git(base, "init", "-q", "-b", "dev", dir);
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["core.hooksPath", "/dev/null"],
      ["commit.gpgsign", "false"],
    ])
      git(dir, "config", k, v);
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const cfg = join(dir, "risa.json");
    writeFileSync(
      cfg,
      JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, planning: true } }, null, 2),
    );
    writeFileSync(join(dir, ".gitignore"), ".loops/\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    side = { base, dir, remote, config: cfg, clones: join(base, "clones") };
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: dir, work: true }] }));
    elsewhere().writeFiles(
      [BACKLOG_FILE, ARCHIVE_FILE, "orchard/backlog.md"],
      () => ({
        [BACKLOG_FILE]: texts.backlog,
        [ARCHIVE_FILE]: texts.archive,
        "orchard/backlog.md": texts.backlog,
      }),
      "seed",
      quiet,
    );
  });

  afterEach(() => dropHub());
}
