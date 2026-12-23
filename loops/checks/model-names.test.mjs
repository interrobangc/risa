// The model-name check (model-names.ts, RISA-4803): a model is named in the role table alone.
import { describe, expect, it } from "vitest";
import { modelNames } from "./model-names.ts";

describe("modelNames", () => {
  it("fails a model named in a module or a script, by its line", () => {
    const at = "loops/dispatch/planted.ts";
    expect(modelNames(at, 'const a = 1;\nconst m = "opus";\n')).toEqual([`${at}:2: const m = "opus";`]);
    for (const line of [
      "run('claude-sonnet-5-5')",
      'x = "gpt-5.5"',
      "`risa job agent --model sonnet`",
      '["--model", "haiku"]',
    ])
      expect(modelNames(at, line), line).toHaveLength(1);
    for (const line of [
      "model=opus",
      '  echo "session.sh prd-x -- --model opus"',
      "code_model=fable",
      "MODEL=opus",
      'args+=(--model "${model:-opus}")',
    ])
      expect(modelNames("loops/commands/planted.sh", line), line).toHaveLength(1);
  });

  it("passes a comment, a flag that only holds a model's name, and a file on the list", () => {
    for (const line of [
      "// on opus, else `sonnet`",
      ' * runs on "opus"',
      'f === "design-fable"',
      "an opus run",
    ])
      expect(modelNames("loops/dispatch/planted.ts", line), line).toEqual([]);
    expect(modelNames("loops/commands/planted.sh", "# --model opus")).toEqual([]);
    expect(modelNames("loops/usage/token-price.ts", '"claude-opus-5": 1')).toEqual([]);
    expect(modelNames("loops/providers/claude.ts", 'const m = "opus";')).toEqual([]);
  });
});
