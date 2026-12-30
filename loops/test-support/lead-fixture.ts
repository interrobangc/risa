// A project whose areas can have leads, for their tests: its checkout and config, a migrated hub and a real private
// store. The project, harbour, is fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { storeFor } from "../store/private-store-write.ts";
import { research } from "../sessions/research.ts";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { dropCalls } from "./held-calls.ts";
import { childEnv } from "./test-env.mjs";
import { freshHub } from "./test-hub.ts";
import { removeTemp, runGroup, tempDir } from "./test-temp.mjs";

export const HARBOUR = "harbour";

/** The project made: its folder ROOT, its checkout MAIN, the ENV its commands run in, a NOTE's text, and its removal. */
export async function leadProject() {
  const root = tempDir("lead-project-");
  const hub = await freshHub(join(root, "hub"));
  const store = join(root, "store.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "main", store]);
  const clones = join(root, "clones");
  storeFor(store, { env: { RISA_INBOX_STORE: clones } }).writeFiles(
    ["README.md"],
    () => ({ "README.md": "the fixture store\n" }),
    "fixture",
    { log: () => {} },
  );
  const main = join(root, "main");
  const sessions = join(main, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const config = join(main, "risa.json");
  writeFileSync(
    config,
    JSON.stringify({ ...fixture, name: HARBOUR, inbox: { repo: store, file: `${HARBOUR}.md` } }),
  );
  const env: NodeJS.ProcessEnv = childEnv({
    HOME: root,
    RISA_CONFIG: config,
    RISA_HUB_URL: hub.url,
    RISA_INBOX_STORE: clones,
    RISA_MACHINE_CONFIG: "",
    RISA_SESSIONS_DIR: sessions,
  });
  const note = (name: string): string => {
    const out: string[] = [];
    research(["show", name], { env, out: (l) => void out.push(l) });
    return out.join("\n");
  };
  const remove = async () => {
    dropCalls();
    await hub.drop();
    removeTemp(root);
  };
  return { root, main, env, note, remove };
}

/** What opens PROJECT's lead of AREA, for putLead; EXTRA over it. */
export const leadRow = (
  project: string,
  area: string,
  extra: { request?: string; openedAt?: string } = {},
) => ({
  ...{ project, area, session: `lead-${area}`, model: "opus", request: "r1" },
  openedAt: "2027-01-15T12:00:00.000Z",
  ...extra,
});
