// The kinds of lease testing owns, declared as data in lease-kinds.json (RISA-4798): what
// loops/queueing/kinds.ts reads. A caller of queueing's lease functions hands them this path;
// loops/lease.sh names the same file.
import { fileURLToPath } from "node:url";

/** The declaration's path. */
export const LEASE_KINDS = fileURLToPath(new URL("./lease-kinds.json", import.meta.url));
