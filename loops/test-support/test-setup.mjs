// The core's test setup, named in every core Vitest project (core:unit,
// tooling:unit, tooling:browser) and in the standalone run's config: no core test
// reads the checkout's own config or a session's state. The environment is
// hermeticEnv's (test-env.mjs): RISA_CONFIG is the fixture project's
// (config-fixture.mjs's FIXTURE_CONFIG: today's names, its own data files) unless
// RISA_TEST_CONFIG names another, whatever the shell held; there is no machine config
// (machine.mjs), never the machine's own ~/.risa; no Claude state file, never the
// machine's own ~/.claude.json, so no test reads the developer's plan or trusted folders
// (RISA_CLAUDE_CONFIG: a path that never exists); the inbox store (RISA_INBOX_STORE) is a
// temp folder of this process's own (test-temp.mjs tempDir, swept once the process is
// gone), never the machine's ~/.risa/inbox-store (RISA-2184); and a session's variables
// are gone. A test that wants another config, a machine config or its own store sets its own.
import { hermeticEnv } from "./test-env.mjs";
import { tempDir } from "../test-temp.mjs";

const env = hermeticEnv(process.env, { inboxStore: tempDir("inbox-store-") });
for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
Object.assign(process.env, env);
