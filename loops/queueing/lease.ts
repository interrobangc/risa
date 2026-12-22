// The lease commands' own process (RISA-4798), started by loops/lease.sh; the door never imports it.
//
//   node loops/queueing/lease.ts holders --root <lease root> --kinds <file> [KIND…]
//     each kind's count, then who holds each of its leases (default: every kind)
import { isMain } from "../shared/is-main.mjs";
import { holderLines } from "./holder-lines.ts";

if (isMain(import.meta.url)) {
  const [command, rootFlag, root, kindsFlag, file, ...rest] = process.argv.slice(2);
  if (command !== "holders" || rootFlag !== "--root" || !root || kindsFlag !== "--kinds" || !file) {
    console.error("usage: lease.ts holders --root <lease root> --kinds <file> [KIND…]");
    process.exit(64);
  }
  console.log(holderLines(root, { kinds: file, only: rest.length ? rest : undefined }).join("\n"));
}
