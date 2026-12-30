// Which of the machine's repos is Risa's own (tool-repo.ts), where one of them can't be read.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { ConfigError } from "./config.ts";
import { configuredRepos, reposWithTool, toolRepo } from "./tool-repo.ts";

it("a repo that can't be read is left out, but not where it may be the one that is asked for", () => {
  const root = testTempDir("tool-repo-");
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  const write = (/** @type {string} */ name, /** @type {any} */ config) => {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(
      join(root, name, "risa.json"),
      typeof config === "string" ? config : JSON.stringify(config),
    );
  };
  const machine = join(root, "machine.json");
  const repos = ["bakery", "oven"].map((name) => ({ path: join(root, name) }));
  writeFileSync(machine, JSON.stringify({ repos }));
  const env = { HOME: root, RISA_MACHINE_CONFIG: machine };
  write("bakery", sample);
  write("oven", { ...sample, tool: { ...sample.tool, self: true } });
  expect(toolRepo(reposWithTool(env))?.path).toBe(join(root, "oven"));
  write("bakery", "{");
  expect(toolRepo(reposWithTool(env))?.path).toBe(join(root, "oven"));
  write("bakery", sample);
  write("oven", "{");
  expect(configuredRepos(env).map((r) => r.path)).toEqual([join(root, "bakery")]);
  expect(() => reposWithTool(env)).toThrow(ConfigError);
  write("oven", sample);
  expect(toolRepo(reposWithTool(env))).toBeNull();
});
