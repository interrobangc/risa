// The machine's Tailscale address (tailnet.ts), by a stub program.
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { stub } from "../test-support/autostart-fixture.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { tailnetAddress, tailscaleBin } from "./tailnet.ts";

/** @type {string} */ let root;
/** @type {any} */ let env;
const says = (/** @type {string} */ body) => stub(root, "tailscale", body);
beforeEach(() => {
  root = testTempDir("tailnet");
  env = childEnv({ PATH: "/usr/bin:/bin", RISA_TAILSCALE: join(root, "tailscale") });
});

it("is the first the program gives in Tailscale's range", async () => {
  says('[ "$*" = "ip -4" ] && printf "192.168.1.4\\n100.63.0.1\\n100.101.102.103\\n100.64.0.9\\n"');
  expect(await tailnetAddress(env)).toBe("100.101.102.103");
});

it("is none with no program, no address in the range, a failure or a program that hangs", async () => {
  expect(await tailnetAddress(env)).toBeNull();
  for (const body of ["echo 100.128.0.1", "echo 100.101.102.103; exit 1", "exit 0"]) {
    says(body);
    expect(await tailnetAddress(env), body).toBeNull();
  }
  says("echo 100.101.102.103; sleep 60");
  expect(await tailnetAddress(env, { timeoutMs: 200 })).toBeNull();
});

it("the program is the one the environment names, or none, else the one on the PATH", () => {
  says("exit 0");
  expect(tailscaleBin(env)).toBe(join(root, "tailscale"));
  expect(tailscaleBin({ ...env, RISA_TAILSCALE: root })).toBeNull();
  expect(tailscaleBin({ ...env, PATH: `/bin:${root}`, RISA_TAILSCALE: "" })).toBe(join(root, "tailscale"));
});
