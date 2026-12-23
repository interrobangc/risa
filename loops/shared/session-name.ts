// The rule a session's name follows: its record's file and its mailbox's folder are named by it.

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The rule in words, for a refusal. */
export const SESSION_NAME_RULE = "a letter or digit, then letters, digits, '.', '_' or '-'";
/** Whether NAME can name a session. */
export const isSessionName = (name: unknown): name is string => typeof name === "string" && NAME.test(name);
