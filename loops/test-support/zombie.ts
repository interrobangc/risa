// A real zombie for a test: a child that has ended and whose live parent never asks for its
// exit. The child must end only after its parent has exec'd: a shell reaps one that ends
// sooner, and then no wait finds a zombie (RISA-5648). So the parent becomes `cat`, whose first
// echo shows the exec is over, and only then is the child let end.
import { once } from "node:events";
import { scaledWait } from "./test-limits.mjs";
import { runGroup, spawnGroup } from "./test-temp.mjs";

// The child waits on descriptor 3; the shell prints its pid and becomes cat.
const SCRIPT = "(read x <&3) & echo $!; exec cat 3<&-";

/** Makes a zombie, kept until the running test ends; resolves to its pid. */
export async function zombie(): Promise<number> {
  const parent = spawnGroup("sh", ["-c", SCRIPT], { stdio: ["pipe", "pipe", "inherit", "pipe"], limit: 60 });
  const [stdin, stdout, , hold] = parent.stdio;
  const pid = Number(String((await once(stdout, "data"))[0]).trim());
  stdin.write("up\n");
  await once(stdout, "data");
  hold.end();
  const stat = () =>
    runGroup("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", limit: 10 }).stdout;
  for (const end = Date.now() + scaledWait(10_000); Date.now() < end;) {
    if (String(stat()).trim().startsWith("Z")) return pid;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`no zombie: pid ${pid} reads "${String(stat()).trim()}"`);
}
