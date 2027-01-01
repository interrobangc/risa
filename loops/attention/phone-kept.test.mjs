// The phone's record (phone-kept.ts) changed by several processes at once (RISA-6321), in a temp home.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { phoneKept } from "./phone-kept.ts";

const KEPT = new URL("./phone-kept.ts", import.meta.url).href;

describe("keepPhone", () => {
  it("loses no process's change to another's", () => {
    const home = testTempDir("phone-kept-");
    const env = childEnv({ HOME: home });
    // Each change is held open a moment, so without the lock the others read the file before it is written.
    const each = join(home, "each.mjs");
    writeFileSync(
      each,
      `import { keepPhone } from ${JSON.stringify(KEPT)};
for (const n of [1, 2, 3])
  keepPhone(process.env, (kept) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
    kept.rang = [...(kept.rang ?? []), { id: process.argv[2] + n }];
  });
`,
    );
    const names = ["a", "b", "c", "d"];
    const script = `${names.map((n) => `"${process.execPath}" "${each}" ${n} & p${n}=$!`).join("\n")}
${names.map((n) => `wait $p${n} || exit 1`).join("\n")}`;
    const r = runGroup("bash", ["-c", script], { env });
    expect(r.status, r.stderr).toBe(0);
    const ids = names.flatMap((n) => [1, 2, 3].map((i) => `${n}${i}`));
    expect((phoneKept(env).rang ?? []).map((n) => n.id).sort()).toEqual(ids);
  });
});
