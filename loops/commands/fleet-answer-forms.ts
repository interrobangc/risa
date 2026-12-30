// The two forms of `fleet answer`, as the family's usage (fleet-front.ts) and the overview (usage.ts) both print them:
// alone here, so the overview loads none of the fleet's modules.

/** Answering another project's ask. */
export const ANSWER_FORM =
  'fleet answer <project> <ask id> <option number or text…> [--said "<the user\'s words>" | --order <p-id>]';
/** Dismissing it. */
export const DISMISS_FORM = "fleet answer <project> <ask id> --done";
