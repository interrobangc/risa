// Agent roles' door (RISA-4803): the only module of loops/roles/ another context imports
// (seal.json, which also lists what it may export); what agent roles is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await. It never imports
// doc.ts or role.ts, which run as processes.
export { describe, flagsChangeModel } from "./describe.ts";
export { DocError, roleDoc, validateDocs } from "./docs.ts";
export type { Occasion, RoleFacts, WantedModels } from "./describe.ts";
