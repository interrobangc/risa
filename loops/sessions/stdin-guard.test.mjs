// The stdin guard (stdin-guard.ts, RISA-3452): which Bash commands wait on a stdin a session's shell never closes.
import { describe, expect, it } from "vitest";
import { stdinRefusal } from "./stdin-guard.ts";

describe("stdinRefusal", () => {
  it("refuses cat with no file and tee with nothing piped in", () => {
    const refused = [
      "cat >> /dev/null",
      "x && cat",
      "tee",
      "tee -a",
      "sudo cat > out",
      "echo $(cat)",
      "(cat)",
      "x && (cat)",
      'echo "$(cat)" < /dev/null',
      'echo "$(cat)" <<EOF\nx\nEOF',
      "cat /dev/null -",
      "cat /dev/stdin",
      "cat <&0",
      "cat 3<<EOF\nx\nEOF",
      "diff <(cat) f",
    ];
    expect(refused.filter((c) => stdinRefusal(c) === null)).toEqual([]);
  });

  it("passes cat with a file, a < file, a pipe or a heredoc, and a command only quoting cat", () => {
    const passed = [
      "cat file",
      "cat < f",
      "cat <f",
      "echo a | cat",
      "cat <<EOF\nnotes\nEOF",
      "cat <<< x",
      "printf x | tee out",
      "cat < /dev/null",
      "echo 'run cat'",
      "git commit -m \"$(cat <<'EOF'\nfix: x\nEOF\n)\"",
      "git log | cat",
      "cat -n a.md",
      "printf x | (cat)",
      "cat --help",
      "printf hello > >(tee /dev/null)",
      "printf hello | tee >(cat) out",
      "cat -- -file",
      "cat -- --help",
      "cat <&3",
      "cat - < f",
      "tee --version",
      'printf x | echo "$(cat)"',
      "(cat) < /dev/null",
      "printf x | sh -c 'cat'",
    ];
    expect(passed.filter((c) => stdinRefusal(c) !== null)).toEqual([]);
  });
});
