// Agent roles' door (RISA-4803): the only module of loops/roles/ another context imports
// (seal.json, which also lists what it may export); what agent roles is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await. It never imports
// doc.ts or role.ts, which run as processes.
export {
  countsAs,
  describe,
  flagsChangeModel,
  isRole,
  kindOfName,
  nameOf,
  readName,
  roleOfSession,
  stepsUpTo,
  topicOfName,
} from "./describe.ts";
export { DocError, roleDoc, validateDocs } from "./docs.ts";
export { pull as pullPrefs, save as savePrefs, show as showPrefs } from "./prefs-copy.ts";
export { aboutRisa, ordersIn, unmarked } from "./orders.ts";
export type { Carrier, Known, Mark, Order } from "./orders.ts";
export { PREFS_FILE, prefsHome, prefsText } from "./prefs-home.ts";
export type { ReadOpts as PrefsReadOpts } from "./prefs-home.ts";
export {
  DEFAULT_FLAVOR,
  FLAVORS,
  drawAdmiral,
  flavorLine,
  flavorOf,
  label,
  personaFor,
  personaNamed,
  personaOfLabel,
  sessionPersona,
  shortLabel,
} from "./persona.ts";
export { namesTopic, roleOfPrompt, sliceOfPrompt } from "./opening.ts";
export { userRules } from "./compose.ts";
export { prompt } from "./prompt.ts";
export type { AgentName, Limits, ModelBy, Occasion, RoleFacts, RoleGets, WantedModels } from "./describe.ts";
export type { Persona } from "./persona.ts";
export type { CommonFacts, PersonaFacts, Prompt, Wait } from "./compose.ts";
export type { PromptFacts, PromptKind } from "./prompt.ts";
