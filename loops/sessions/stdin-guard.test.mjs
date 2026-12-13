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

  it("reads a redirect joined to the command word as a redirect (RISA-3764)", () => {
    const refused = ["cat>>/dev/null", "cat>/dev/null", "tee>>x"].filter((c) => stdinRefusal(c) === null);
    const passed = ["cat</dev/null", "cat<file", "cat file>>out", "echo a>>b"].filter(
      (c) => stdinRefusal(c) !== null,
    );
    expect({ refused, passed }).toEqual({ refused: [], passed: [] });
  });

  it("reads every redirect joined into a word, in any order (RISA-3764)", () => {
    const refused = ["cat>out>err", "cat 2>&1>out", "tee>x>y"].filter((c) => stdinRefusal(c) === null);
    const passed = [
      "cat>out</dev/null",
      "cat</dev/null>out",
      "cat >out</dev/null",
      "cat 2>err</dev/null",
    ].filter((c) => stdinRefusal(c) !== null);
    expect({ refused, passed }).toEqual({ refused: [], passed: [] });
  });

  it("splits a joined word only at an operator met unquoted (RISA-3772)", () => {
    const refused = [
      'cat>"out<in"',
      "cat>'out<in'",
      "cat>out\\<in",
      'cat >"a<b"',
      'cat>"a>b"',
      'cat>"a&>b"',
    ].filter((c) => stdinRefusal(c) === null);
    const passed = ["cat>out</dev/null", "cat 2>&1 <f", 'cat>"out"</dev/null'].filter(
      (c) => stdinRefusal(c) !== null,
    );
    const stillRefused = ["cat>>/dev/null", "cat>out"].filter((c) => stdinRefusal(c) === null);
    expect({ refused, passed, stillRefused }).toEqual({ refused: [], passed: [], stillRefused: [] });
  });

  it("reads a paren quoted in a group as data, both quote kinds (RISA-3764)", () => {
    const refused = [
      '{ echo ")"; cat; }',
      "{ echo ')'; cat; }",
      '{ printf ")"; }; cat',
      "{ printf ')'; }; cat",
      '(echo ")"; cat)',
      '(echo "$(printf ")")"; cat)',
    ].filter((c) => stdinRefusal(c) === null);
    const passed = [
      'printf x | { echo ")"; cat; }',
      "printf x | { echo ')'; cat; }",
      '{ printf ")"; }; echo a',
    ].filter((c) => stdinRefusal(c) !== null);
    expect({ refused, passed }).toEqual({ refused: [], passed: [] });
  });

  it("reads a brace group as its parenthesised form, fed by a pipe or a redirect after it (RISA-3764)", () => {
    const refused = ["{ cat; cat; }", "echo hi; { cat; }", "echo '{ x'; cat; echo '}'"].filter(
      (c) => stdinRefusal(c) === null,
    );
    const passed = [
      "printf x | { cat; cat; }",
      "printf x | { cat; }",
      "{ cat; } < /dev/null",
      "printf x | { echo a; cat | cat; }",
      "printf x | { cat <<EOF\n}\nEOF\ncat; }",
    ].filter((c) => stdinRefusal(c) !== null);
    expect({ refused, passed }).toEqual({ refused: [], passed: [] });
  });
});
