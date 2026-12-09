// The kill guard (kill-guard.ts, RISA-2850): which Bash commands kill by pattern.
import { describe, expect, it } from "vitest";
import { killRefusal } from "./kill-guard.ts";

describe("killRefusal", () => {
  it("refuses pkill and killall as a command, and kill fed by pgrep or ps", () => {
    const refused = [
      "pkill -f x -n -U 501",
      "killall node",
      "kill $(pgrep -f x)",
      "pgrep -f x | xargs kill",
      "kill `ps -ax -o pid=`",
      "sudo /usr/bin/pkill x",
      "sh -c 'pkill x'",
      "ls && ps aux | grep x | xargs -n 1 kill -9",
      "pgrep -f x | xargs -I{} kill {}",
      "pgrep -f x | xargs -I {} kill {}",
      "pgrep -f x | xargs -I % kill %",
      "{ pkill x; }",
      "cat <<EOF\nnotes\nEOF\npkill x",
      'echo "a << b"; pkill -f x',
      'echo "a<<b" && killall node',
    ];
    expect(refused.filter((c) => killRefusal(c) === null)).toEqual([]);
  });

  it("passes a heredoc body that names pkill or killall", () => {
    const passed = [
      "cat > notes.md <<'EOF'\nkillall node is now refused\nEOF",
      "git commit -m \"$(cat <<'EOF'\nfix: don't run it (it kills)\npkill -f x is refused\nEOF\n)\"",
      "cat <<-END\n\tpkill x\n\tEND",
      'echo "a << b"; cat <<EOF\npkill -f x\nEOF',
    ];
    expect(passed.filter((c) => killRefusal(c) !== null)).toEqual([]);
  });

  it("passes plain pgrep, kill by pid and a command that only names pkill", () => {
    const passed = ["pgrep -f x", "kill 123", "echo pkill", "git log | grep killall", "pgrep x; kill 123"];
    expect(passed.filter((c) => killRefusal(c) !== null)).toEqual([]);
  });
});
