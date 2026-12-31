// Which commands wait their turn for a check lease when a job starts them (RISA-5772).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { checkWeight, commandsOf, heavyRefusal } from "./heavy-command.ts";
import { shellRefusal } from "./heavy-project.ts";

const SCRIPTS = /** @type {Record<string, string>} */ ({
  lint: 'pnpm typegen && NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--max-old-space-size=8192" eslint .',
  "lint:files": "eslint --no-warn-ignored",
  "format:check": "node scripts/format.mjs",
  typegen: "react-router typegen",
  typecheck: "pnpm -r --no-sort typecheck",
  test: "vitest run",
  "test:tooling": "node scripts/tooling-tests.mjs",
  "check:static": "scripts/static.sh",
  "docs:budget": "node scripts/budget.mjs",
  dev: "vite dev",
  loop: "pnpm loop",
});
/** @type {(name: string, dir: string) => string | null} */
const scriptOf = (name, dir) => {
  if (dir === "apps/web") return name === "build" ? "vite build" : name === "docs" ? "echo" : null;
  return SCRIPTS[name] ?? null;
};
const isFile = (/** @type {string} */ path) => /\.\w+$/.test(path) && path !== "gone.test.ts";
const project = { scriptOf, isFile, whole: ["pnpm whole", "node a.mjs && node b.mjs"] };
const heavy = (/** @type {string} */ text) => checkWeight(["bash", "-c", text], project) === "heavy";

describe("a heavy command", () => {
  it.each([
    "pnpm exec vitest run",
    "pnpm vitest run apps/web/components",
    "npx vitest run --project web:components",
    "pnpm exec vitest run a.test.ts apps/web/components",
    "pnpm exec vitest related --run src/a.ts",
    `pnpm exec vitest run ${Array.from({ length: 11 }, (_, i) => `src/t${i}.test.ts`).join(" ")}`,
    "pnpm test",
    "pnpm run lint",
    "npm run lint",
    "pnpm --filter @lamps/web typecheck",
    "pnpm --filter @lamps/web build",
    "pnpm -r build",
    "pnpm test:tooling",
    "pnpm check:static",
    "pnpm whole",
    "npx tsc --noEmit",
    "cd apps/web && NODE_ENV=test nice -n 10 npx eslint .",
    "pnpm lint:files src",
    "vite build",
    "pnpm exec vitest run a.test.ts; pnpm lint",
    "(pnpm exec tsc -b) 2>&1 | tail -5",
    // What names no file: an option's value, a bare folder.
    "pnpm exec vitest run --config vitest.config.mjs",
    "pnpm exec vitest run --someday a.test.ts",
    "pnpm exec vitest run a.test.ts components",
    "pnpm exec eslint src/a.ts ci",
    'pnpm exec vitest run "$FILES"',
    "npm run --silent lint",
    "pnpm run --filter @lamps/web build",
    "pnpm exec --silent eslint .",
    // In the folder it moved to.
    "cd apps/web && pnpm build",
    "cd apps && cd web && pnpm build",
    "pnpm -C apps/web build",
    'cd "$WEB" && pnpm build',
    // Whole formatting.
    "pnpm exec prettier --check .",
    "npx prettier --write 'src/**/*.ts'",
    "pnpm format:check",
    'echo "$X"; pnpm lint',
    "echo ${X:-a} && pnpm lint",
    "echo $(pnpm lint)",
    // A heredoc's body runs its substitutions, where its delimiter isn't quoted (RISA-6140).
    "cat <<EOF\n$(pnpm test)\nEOF",
    "cat <<-EOF > out.md\n\tit's `pnpm lint`\n\tEOF",
    "cat <<'A' <<B\n$(ls)\nA\n${X} $(pnpm lint)\nB",
    "cat <<EOF\nx\nEOF\npnpm lint",
    // What a tool or a filter takes for more than one file.
    "pnpm exec eslint ci loops/a.mjs",
    "pnpm exec vitest run test.mjs",
    "cd loops/usage && ../../node_modules/.bin/vitest run --root ../.. page.test.mjs",
    "pnpm exec vitest run ./page.test.mjs",
    "pnpm -w eslint .",
    "pnpm -w vitest run",
    "pnpm --filter web lint",
    "node a.mjs && node b.mjs",
    "pnpm exec vitest run gone.test.ts",
    // Another package, however npm is told.
    "npm run --workspace web build",
    "npm run -w web build",
    "npm run build -w web",
    "yarn workspace web build",
    // A subshell's folder ends with it; a keyword is no command.
    "(cd apps/web && pnpm docs) && pnpm lint",
    'if [ "$RISA_JOB_EXIT" = 0 ]; then pnpm typecheck; fi',
    "for a in 1 2; do ! pnpm lint; done",
    "timeout 5m pnpm lint",
    "timeout -s TERM -k 5s 60 pnpm exec eslint .",
    "env -u CI nice -n 10 pnpm lint",
    "caffeinate -s pnpm lint",
    "caffeinate -dis pnpm test",
    "xargs -o pnpm lint",
    "xargs -I {} -n 1 pnpm exec eslint {}",
    "exec -a lamp pnpm lint",
    "{ pnpm lint; }",
    "pnpm exec eslint src/{a,b}.ts",
    "pnpm -w t",
    "pnpm tst",
    "pnpm -w test page.test.mjs",
    "git diff --name-only | xargs pnpm exec eslint",
  ])("is %s", (text) => {
    expect(heavy(text)).toBe(true);
  });

  it("is the same typed as words", () => {
    expect(checkWeight(["pnpm", "exec", "vitest", "run", "apps/web"], project)).toBe("heavy");
    expect(checkWeight(["pnpm", "exec", "vitest", "run", "apps/web/a.test.ts"], project)).toBe("light");
  });
});

it.each([
  "pnpm lint && risa lease run -- pnpm typecheck",
  "bash -c 'eslint . && risa check --quick hand-off'",
])("a heavy command beside one that waits its turn itself is a mix: %s", (text) => {
  expect(checkWeight(["bash", "-c", text], project)).toBe("mixed");
});

describe("any other", () => {
  it.each([
    "pnpm exec vitest run --maxWorkers 2 loops/a.test.mjs ci/b.test.ts:12",
    'pnpm exec vitest run src/a.test.ts -t "gives back; the lamp"',
    "pnpm test apps/web/a.test.tsx",
    "pnpm lint:files src/a.ts src/b.ts",
    "pnpm exec eslint src/a.ts > /tmp/out.txt",
    "pnpm exec prettier --check --ignore-unknown docs/a.md .github/ci.yml src/a.ts",
    "pnpm exec eslint --config eslint.config.js --no-warn-ignored src/a.ts",
    "cd apps/web && pnpm docs",
    "cd apps/web && pnpm exec vitest run src/a.test.ts",
    "pnpm --filter @lamps/web test src/a.test.ts",
    "pnpm docs:budget",
    "pnpm dev",
    "pnpm install",
    "pnpm loop",
    "npx vitest --version",
    "timeout -s TERM 60 pnpm exec eslint src/a.ts",
    "caffeinate -s sleep 5",
    'git commit -m "test: run pnpm lint and vitest run"',
    "echo 'pnpm lint && pnpm test'",
    "gh run watch 5 --exit-status",
    "node scripts/one.mjs",
    // They wait their turn themselves.
    "risa check --quick hand-off",
    "risa lease run -- pnpm lint",
    "risa --no-pin check-and-land lamp -m 'feat: a lamp'",
    "pnpm typegen && risa lease run -- pnpm lint",
  ])("starts at once: %s", (text) => {
    expect(["heavy", "mixed"]).not.toContain(checkWeight(["bash", "-c", text], project));
  });

  it("is read past quotes, escapes and redirections", () => {
    expect(commandsOf(`a 'b; c' "d \\"e\\"" f\\ g 2>&1 && h | i\nj`)).toEqual([
      ["a", "b; c", 'd "e"', "f g", "2>&1"],
      ["h"],
      ["i"],
      ["j"],
    ]);
  });
});

describe("a session's shell (RISA-6020)", () => {
  const light = ["pnpm format:check", "make docs"];
  const refusal = (/** @type {string} */ text) => heavyRefusal(text, { ...project, light }, "risa");

  it.each([
    // Words that only name a check.
    "grep -rn 'pnpm typecheck' docs",
    "echo pnpm typecheck",
    'git commit -m "fix: pnpm lint and tsc --noEmit pass"',
    "git commit -F - <<'EOF'\nfix: a lamp\n\npnpm typecheck\npnpm test\nEOF",
    "cat > plan.md <<EOF\npnpm lint\nEOF\ngit add plan.md",
    "cat <<-'A B' >> x.md\n\tpnpm lint\n\tA B\necho done",
    "cat <<'EOF'\n$(pnpm test) `pnpm lint`\nEOF",
    "cat <<\\EOF\n$(pnpm test)\nEOF",
    "cat <<EOF\n\\$(pnpm test) \\`pnpm lint\\` $(git log -1)\nEOF",
    "ls # then pnpm typecheck",
    "git log <<< 'pnpm lint'",
    // What can't be told.
    'pnpm exec vitest run "$FILES"',
    "pnpm exec eslint $(git diff --name-only)",
    'eval "$CMD"',
    "bash scripts/all.sh",
    "echo 'unclosed && pnpm lint",
    "git commit -m \"$(cat <<'EOF'\nfix: a lamp (it's one)\n\npnpm typecheck\nEOF\n)\"",
    "git log $(git merge-base main HEAD) eslint",
    // A tool that only says something of itself.
    "pnpm exec tsc --showConfig",
    "xcodebuild -list",
    // xcrun finding a tool, or running one that only says something (RISA-6117).
    "xcrun --find xcodebuild",
    "xcrun -sdk iphonesimulator -f xcodebuild",
    "xcrun --sdk iphonesimulator --show-sdk-path",
    "xcrun xcodebuild -list",
    "xcrun simctl list devices",
    "./gradlew dependencies --configuration runtimeClasspath",
    "./gradlew -p app dependencies",
    // Files named one by one in another package.
    "pnpm --filter web exec eslint src/a.ts 'src/[id].tsx'",
    // Files the line itself writes, a list of them, a few by a pattern for the formatter, or handed on.
    "echo x > src/new.test.ts && pnpm exec vitest run src/new.test.ts",
    "pnpm exec eslint src/{a,new}.ts",
    "pnpm exec prettier --write src/*.ts docs/lamp* apps/*/PAGE.md",
    "git diff --name-only | xargs pnpm exec prettier --write",
    // Light, or queued already.
    "pnpm exec vitest run apps/web/a.test.ts",
    "pnpm exec eslint src/a.ts src/b.ts",
    "risa job start -- pnpm typecheck",
    "cd apps && risa job start --label types -- bash -c 'pnpm typecheck && pnpm lint'",
    "risa check-and-land lamp -m 'feat: a lamp'",
    "risa lease run -- pnpm lint",
    // The project's own light ones, with what follows.
    "pnpm format:check",
    "pnpm format:check docs && make docs",
  ])("runs %j", (text) => {
    expect(refusal(text)).toBe("");
  });

  it.each([
    ["pnpm typecheck", "risa job start -- pnpm typecheck"],
    // A run on a simulator, by hand (RISA-6117).
    ["xcodebuild test -scheme Lamp", "risa job start -- xcodebuild test -scheme Lamp"],
    ["xcrun xcodebuild test -scheme Lamp", "risa job start -- xcrun xcodebuild test -scheme Lamp"],
    [
      "/usr/bin/xcrun --sdk iphonesimulator -r xcodebuild test",
      "risa job start -- /usr/bin/xcrun --sdk iphonesimulator -r xcodebuild test",
    ],
    ["pnpm exec vitest run apps/web", "risa job start -- pnpm exec vitest run apps/web"],
    [
      "cd /work && pnpm exec tsc -b 2>&1 | tail -5",
      "risa job start -- bash -c 'cd /work && pnpm exec tsc -b 2>&1 | tail -5'",
    ],
    ["CI=1 pnpm test", "risa job start -- bash -c 'CI=1 pnpm test'"],
    ["cat <<EOF\nx\nEOF\npnpm lint", "risa job start -- bash -c 'cat <<EOF\nx\nEOF\npnpm lint'"],
    // In a substitution, quoted or not.
    [
      'out="$(pnpm exec tsc --noEmit 2>&1)"',
      `risa job start -- bash -c 'out="$(pnpm exec tsc --noEmit 2>&1)"'`,
    ],
    ["pnpm exec prettier --check **/*.ts", "risa job start -- bash -c 'pnpm exec prettier --check **/*.ts'"],
    ["pnpm exec eslint src/*.ts", "risa job start -- bash -c 'pnpm exec eslint src/*.ts'"],
    ["pnpm exec prettier --write src", "risa job start -- pnpm exec prettier --write src"],
    ["out=`pnpm lint`", "risa job start -- bash -c 'out=`pnpm lint`'"],
    ["pnpm --filter web exec eslint src", "risa job start -- pnpm --filter web exec eslint src"],
    // Queued by itself, with its folder and settings: a job refuses the two together.
    ["CI=1 pnpm lint && risa check-and-land lamp", "risa job start -- bash -c 'CI=1 pnpm lint'"],
    [
      "risa check-and-land lamp > out.txt; cd apps && pnpm lint",
      "risa job start -- bash -c 'cd apps && pnpm lint'",
    ],
    [
      "cd nope; cd apps; pnpm lint && risa check-and-land lamp",
      "risa job start -- bash -c 'cd nope; cd apps; pnpm lint'",
    ],
    ["risa check-and-land lamp && pnpm lint", "risa job start -- pnpm lint"],
    // It runs whatever the other came to, and its exit is its own.
    ["risa check --quick hand-off || pnpm lint", "risa job start -- pnpm lint"],
    ["pnpm lint; risa check --quick hand-off;", "risa job start -- pnpm lint"],
    ["pnpm lint 2>&1 | tail; risa check --quick a", "risa job start -- bash -c 'pnpm lint 2>&1 | tail'"],
    // What stands between is as typed: its input, its conditions, what it needs done first.
    [
      "risa check --quick a && git show :src/a.mjs | pnpm exec eslint --stdin",
      "risa job start -- bash -c 'git show :src/a.mjs | pnpm exec eslint --stdin'",
    ],
    [
      'test "$T" = web &&\ncd web; pnpm lint && risa check --quick a',
      `risa job start -- bash -c 'test "$T" = web &&\ncd web; pnpm lint'`,
    ],
    [
      "cd web || cd api; pnpm lint && risa check --quick a",
      "risa job start -- bash -c 'cd web || cd api; pnpm lint'",
    ],
    [
      "git switch lamp && pnpm lint; risa check --quick a",
      "risa job start -- bash -c 'git switch lamp && pnpm lint'",
    ],
    ["cd web && \\\n  pnpm typecheck", "risa job start -- bash -c 'cd web && \\\n  pnpm typecheck'"],
    // No file it is given makes a type check or a build light.
    ["pnpm --filter web typecheck src/a.ts", "risa job start -- pnpm --filter web typecheck src/a.ts"],
    ["./gradlew tasks build", "risa job start -- ./gradlew tasks build"],
    [
      "bash -c 'pnpm lint && risa check-and-land lamp' 2>&1",
      "risa job start -- bash -c 'bash -c '\\''pnpm lint'\\'' 2>&1'",
    ],
    ["pnpm lint && risa check-and-land lamp", "risa job start -- pnpm lint"],
  ])("refuses %j with the line that queues it", (text, line) => {
    expect(refusal(text)).toContain(`\n  ${line}\n`);
  });

  it("goes by the whole word of a light check, and by none the project doesn't name", () => {
    const scriptOf = (/** @type {string} */ name) =>
      name === "format:check-all" ? "prettier --check ." : null;
    const all = { ...project, light, scriptOf };
    expect(heavyRefusal("pnpm format:check-all", all, "risa")).not.toBe("");
    expect(heavyRefusal("pnpm format:check", project, "risa")).not.toBe("");
  });
});

it("a job starts the project's own light check at once (RISA-6020)", () => {
  expect(checkWeight(["pnpm", "format:check"], { ...project, light: ["pnpm format:check"] })).toBe("light");
});

it("holds a script the project names heavy to the queue, whatever follows it, and no other (RISA-6150)", () => {
  const named = { ...project, heavy: ["pnpm try:lamp"], light: ["pnpm try:lamp --list"] };
  const refused = (/** @type {string} */ text) => heavyRefusal(text, named, "risa");
  expect(checkWeight(["pnpm", "try:lamp", "--phone"], named)).toBe("heavy");
  expect(refused("cd apps && pnpm try:lamp --phone")).toContain(
    "\n  risa job start -- bash -c 'cd apps && pnpm try:lamp --phone'\n",
  );
  for (const text of ["pnpm try:lamp-shade", "pnpm try:lamp --list", "echo pnpm try:lamp"])
    expect(refused(text), text).toBe("");
  expect(heavyRefusal("pnpm try:lamp", project, "risa")).toBe("");
});

describe("a script the project names heavy (RISA-6150)", () => {
  const phone = "node scripts/try.mjs --device 'iPhone 16'";
  const named = {
    ...project,
    heavy: ["node try.mjs", phone, "pnpm try:lamp ios", "node load.mjs --cores 16"],
    light: [
      "node try.mjs --list",
      "node try.mjs --profile local",
      "node try.mjs --device 'iPhone 16' --list",
    ],
  };
  const weight = (/** @type {string} */ text) => checkWeight(["bash", "-c", text], named);

  it.each([
    "node try.mjs",
    "cd apps && node try.mjs --slow | tail -3",
    'node try.mjs --device "$(cat device.txt)"',
    "CI=1 timeout 60 node try.mjs",
    "if cd apps; then node try.mjs; fi",
    'out="$(node try.mjs)"',
    'node scripts/try.mjs --device "iPhone 16" --slow',
    "pnpm try:lamp ios>run.log 2>&1",
    'node load.mjs --cores "16">run.log',
    "node try.mjs --list && node try.mjs",
    // Another argument than the light one's, though its text begins the same.
    "node try.mjs --profile 'local simulator'",
  ])("is heavy: %s", (text) => {
    expect(weight(text)).toBe("heavy");
  });

  it.each(["node try.mjs.bak", "node scripts/try.mjs", "pnpm try:lamp 'ios>16'", "echo node try.mjs"])(
    "is not %s",
    (text) => {
      expect(weight(text)).toBeNull();
    },
  );

  it("is not the light one beside it, whatever follows", () => {
    expect(weight("node try.mjs --list --json")).toBe("light");
    expect(weight("node try.mjs --device 'iPhone 16' --list --json")).toBe("light");
    expect(checkWeight(["node", "try.mjs", "--device", "iPhone 16", "--list"], named)).toBe("light");
  });
});

describe("a light entry of several commands (RISA-6192)", () => {
  const entry = "pnpm lint && node tidy.mjs";
  const weight = (/** @type {string} */ text, light = [entry]) =>
    checkWeight(["bash", "-c", text], { ...project, light });

  it.each([
    entry,
    `${entry} --all`,
    `${entry} --all | tail -3`,
    `${entry}>run.log 2>&1`,
    `${entry} --base "$(git rev-parse HEAD)"`,
    `${entry} <(echo x)`,
    `${entry}<in.txt`,
  ])("is light with what follows it: %s", (text) => {
    expect(weight(text)).toBe("light");
    expect(weight(text, [])).toBe("heavy");
  });

  it.each([
    "pnpm lint",
    "pnpm lint && node tidy.mjs-all",
    "pnpm lint --fix && node tidy.mjs",
    "node tidy.mjs && pnpm lint",
    "pnpm lint || node tidy.mjs",
    "(pnpm lint) && node tidy.mjs",
    `${entry} --base "$(pnpm lint)"`,
    `${entry}<(echo x)`,
    `${entry}>(cat)`,
    `${entry}2>run.log`,
    `${entry} --all && pnpm exec tsc --noEmit`,
    `pnpm exec tsc --noEmit && ${entry}`,
  ])("exempts nothing else: %s", (text) => {
    expect(weight(text)).toBe("heavy");
  });

  it("never takes a folder a subshell left again for the entry's", () => {
    const light = ["cd apps/web && pnpm lint"];
    expect(weight("cd apps/web && pnpm lint --quiet", light)).toBe("light");
    expect(weight("(cd apps/web) && pnpm lint", light)).toBe("heavy");
  });

  it("is light where the whole line is one of the project's whole checks too", () => {
    const whole = [`${entry} --all`];
    expect(checkWeight(["bash", "-c", whole[0]], { ...project, whole, light: [entry] })).toBe("light");
    expect(checkWeight(["bash", "-c", whole[0]], { ...project, whole })).toBe("heavy");
  });
});

it("reads both lists from the project's own config (RISA-6150)", () => {
  const repo = testTempDir("heavy-config-");
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  const commands = { ...sample.commands, heavy: ["pnpm try:lamp"], light: ["pnpm try:lamp --list"] };
  const config = join(repo, "risa.json");
  writeFileSync(config, JSON.stringify({ ...sample, commands }));
  const refused = (/** @type {string} */ text) => shellRefusal(text, repo, { RISA_CONFIG: config }, "test");
  expect(refused("pnpm try:lamp")).toContain("job start -- pnpm try:lamp");
  expect(refused("pnpm try:lamp --list")).toBe("");
});

it("lets a project's whole check be named light (RISA-6020)", () => {
  const both = { ...project, whole: ["pnpm lint && pnpm typecheck", "pnpm lint"] };
  for (const text of both.whole) {
    expect(heavyRefusal(text, both, "risa")).not.toBe("");
    expect(heavyRefusal(text, { ...both, light: [text] }, "risa")).toBe("");
  }
});

it("lets a script of the project's run that no line could part (RISA-6020)", () => {
  const scriptOf = () => "eslint . && risa browser --changed";
  const mixed = { ...project, scriptOf };
  expect(heavyRefusal("pnpm ship", mixed, "risa")).toBe("");
  // Never what stands beside it.
  expect(heavyRefusal("pnpm exec tsc --noEmit && pnpm ship", mixed, "risa")).toContain(
    "\n  risa job start -- pnpm exec tsc --noEmit\n",
  );
});

it.each([
  "for d in web api; do pnpm --filter $d lint; risa check --quick $d; done",
  "if ! risa check --quick a; then pnpm lint; fi",
  "pnpm lint && risa check --quick a && pnpm typecheck",
  "cd web || risa check --quick a; pnpm lint",
  "cd apps && risa check --quick a > out.txt; pnpm lint",
  "cd nope; risa check --quick a; cd bin; pnpm lint",
  "export CI=1; risa check --quick a; pnpm lint",
  "risa check --quick a || cd apps; pnpm lint",
  "risa check --quick a && export CI=1 || pnpm lint",
  "risa check --quick a | tail; pnpm lint",
  'test "$T" = web && { echo hi; cd web; }; pnpm lint && risa check --quick a',
  "git show :src/a.mjs | (cd apps && pnpm exec eslint --stdin); risa check --quick a",
  "risa check --quick a; pnpm exec eslint --stdin <<EOF\nlamp()\nEOF",
  "risa check --quick a && (cd apps && pnpm exec eslint --stdin) < staged.mjs",
  "(cd apps && risa check --quick a); pnpm lint",
  "if test -d web; then cd web; else cd api; fi; pnpm lint && risa check --quick a",
  "f() { pnpm lint; }; f; risa check --quick a",
])("says to type apart what a job alone would run otherwise: %j (RISA-6020)", (text) => {
  const why = heavyRefusal(text, project, "risa");
  expect(why).toMatch(/type the two apart/);
  expect(why).not.toContain("job start");
});
