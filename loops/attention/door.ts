// Attention's door (RISA-4986): the only module of loops/attention/ another context imports
// (seal.json, which also lists what it may export); what attention is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: the front
// door loads it before every gated command. It never reaches the store's hub-ops.ts.
export { gateText, statusText } from "./notice-gate.ts";
export { MAX_TEXT, createNotice, listNotices, oneLine, withdrawNotice } from "./notices.ts";
export type { Notice } from "./notices.ts";
