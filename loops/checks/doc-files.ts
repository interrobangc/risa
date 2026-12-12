// Which Markdown is code: one rule for the check plan, the tooling tests and the landing.
// It imports nothing, so a script copied without ci/ or the check plan still loads it.

/**
 * Whether a changed file is a prompt's words (RISA-2659): Markdown that sessions start
 * from and tests read, where a mistyped mark stops every session of its kind from opening.
 */
export const isPromptText = (file: string): boolean => /^loops\/prompts\/[^/]+\.md$/.test(file);

/** Whether a changed file is Markdown that is no code: any but a prompt's words. */
export const isMarkdownDoc = (file: string): boolean => file.endsWith(".md") && !isPromptText(file);
