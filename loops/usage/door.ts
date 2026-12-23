// Usage's door (RISA-4926): the only module of loops/usage/ another context imports (seal.json,
// which also lists what it may export); what usage is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: the
// hub's child process and every status line load it. None of them imports config-or-exit.ts, which
// exits as it loads: a broken config is the fronts' to tell.
export { laneHours } from "./lane-hours.ts";
export type { IsHotfix, LaneRow } from "./lane-hours.ts";
export { BASE_MODEL, PRICES, priceOf, unpricedModels, weightedTokens } from "./token-price.ts";
export type { Price, Prices, WeightRow } from "./token-price.ts";
