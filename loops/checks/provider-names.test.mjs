// The provider-name check (provider-names.ts, RISA-4804): a program is told by its adapter alone.
import { describe, expect, it } from "vitest";
import { ALLOWED, providerNames } from "./provider-names.ts";

describe("providerNames", () => {
  it("fails a program tested by its id in a module or a script, by its line", () => {
    const at = "loops/dispatch/planted.ts";
    expect(providerNames(at, 'const a = 1;\nif (cli === "codex") a();\n')).toEqual([
      `${at}:2: if (cli === "codex") a();`,
    ]);
    for (const line of ["adapterFor('claude')", "x = `codex`", "`session.sh x --cli codex`"])
      expect(providerNames(at, line), line).toHaveLength(1);
    for (const line of [
      "[[ $rec_cli == codex ]] && a=1",
      '[ "$cli" = "claude" ]',
      "  codex) codex=true ;;",
      'case $cli in "" | claude) x=1 ;; esac',
      "case $cli in claude | codex) x=1 ;; esac",
    ])
      expect(providerNames("loops/sessions/planted.sh", line), line).toHaveLength(1);
  });

  it("passes a comment, a longer word, providers and a file on the list", () => {
    for (const line of ['// on "codex"', ' * else "claude"', '"codex-review"', '"~/.claude"'])
      expect(providerNames("loops/dispatch/planted.ts", line), line).toEqual([]);
    for (const line of ["# == codex", "refuse_cause=codex", 'echo "$(claude --version)"'])
      expect(providerNames("loops/sessions/planted.sh", line), line).toEqual([]);
    for (const file of [...Object.keys(ALLOWED), "loops/providers/processes.ts"])
      expect(providerNames(file, 'if (cli === "codex") a();'), file).toEqual([]);
  });
});
