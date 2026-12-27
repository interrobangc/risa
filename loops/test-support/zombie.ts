// A real zombie for a test: a child that has ended and whose live parent never asks for its
// exit. The child must end only after its parent has exec'd: a shell reaps one that ends
// sooner, and then no wait finds a zombie (RISA-5648). So the parent becomes `cat`, whose first
// echo shows the exec is over, and only then is the child let end.
import { scaledWait } from "./test-limits.mjs";
import { runGroup, spawnGroup } from "./test-temp.mjs";

// The child waits on descriptor 3; the shell prints its pid and becomes cat. Only the parent
// holds the output, so it ends if the parent does.
const SCRIPT = "(read x <&3) >/dev/null & echo $!; exec cat 3<&-";

/**
 * PID's state as ps gives it. Its parent never reaps it, so it can't be gone: no state is a
 * ps that failed, whatever its exit (macOS's can fail with 0), and throws with what it said.
 * Words on stderr beside a state are no failure: bash warns there of a locale it lacks.
 */
function stateOf(pid: number): string {
  const r = runGroup("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", limit: 10 });
  const state = String(r.stdout ?? "").trim();
  if (r.error || r.status !== 0 || !state)
    throw new Error(
      `zombie: ps of pid ${pid} failed: ${r.error ?? `exit ${r.status ?? r.signal}, state "${state}", ${r.stderr || "no stderr"}`}`,
    );
  return state;
}

/** Makes a zombie, kept until the running test ends; resolves to its pid. */
export async function zombie(): Promise<number> {
  const parent = spawnGroup("sh", ["-c", SCRIPT], { stdio: ["pipe", "pipe", "inherit", "pipe"], limit: 60 });
  const [stdin, stdout, , hold] = parent.stdio;
  const chunks = stdout[Symbol.asyncIterator]();
  /** The next output, or an error naming STEP when it ends or runs late. */
  const next = (step: string) =>
    new Promise<string>((ok, fail) => {
      const late = setTimeout(
        () => fail(new Error(`zombie: ${step}: no output in time`)),
        scaledWait(10_000),
      );
      chunks
        .next()
        .then((r: { done?: boolean; value?: unknown }) =>
          r.done ? fail(new Error(`zombie: ${step}: the output ended first`)) : ok(String(r.value).trim()),
        )
        .catch(fail)
        .finally(() => clearTimeout(late));
    });
  const pid = Number(await next("the child's pid"));
  stdin.write("up\n");
  await next("the exec into cat");
  hold.end();
  let state = "";
  for (const end = Date.now() + scaledWait(10_000); Date.now() < end;) {
    state = stateOf(pid);
    if (state.startsWith("Z")) return pid;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`no zombie: pid ${pid} reads "${state}"`);
}
