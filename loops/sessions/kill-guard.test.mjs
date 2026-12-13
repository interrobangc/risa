// The kill guard (kill-guard.ts, RISA-2850): which Bash commands kill by pattern.
import { describe, expect, it } from "vitest";
import { killRefusal, parse } from "./kill-guard.ts";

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

  it("refuses kill fed by a variable or loop a finder fills, and passes a pid, $! or a pid file (RISA-2927)", () => {
    const refused = [
      "for p in $(pgrep x); do kill $p; done",
      "pids=$(pgrep x); kill $pids",
      "pgrep x | while read p; do kill $p; done",
      "ps aux | grep x | awk '{print $2}' | while read p; do kill -9 \"$p\"; done",
      "pid=`pidof node` && kill ${pid}",
      "while read p; do kill $p; done < <(pgrep -f x)",
    ];
    const passed = [
      "kill 1234",
      "sleep 9 & kill $!",
      "kill $(cat x.pid)",
      "pids=$(pgrep x); echo $pids",
      "for p in $(pgrep x); do echo $p; done",
      "pids=$(pgrep x); kill $!",
    ];
    expect(refused.filter((c) => killRefusal(c) === null)).toEqual([]);
    expect(passed.filter((c) => killRefusal(c) !== null)).toEqual([]);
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

  it("records the offsets of unquoted redirect operators in each word only (RISA-3772)", () => {
    const cuts = (command) => parse(command)[0][0].cuts;
    expect({
      plain: cuts("cat>out</dev/null 2>&1 x&>y"),
      quoted: cuts(`cat>"a<b" >'c>d' e\\<f`),
      inner: cuts("x$(a<b)>c <(d>e)<f"),
    }).toEqual({
      plain: [[3, 7], [1], [1, 2]],
      quoted: [[3], [0], []],
      inner: [[2], [1]],
    });
  });
});
