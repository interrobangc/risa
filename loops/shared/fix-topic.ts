// What a fix topic is, by its name alone: the backlog's rows and the reviews' briefs read it here (RISA-5344).

/** Whether TOPIC is a fix topic: `fixes-*` (plans/fixes-rules.md), a bare `fixes-` being none. */
export const isFixTopic = (topic: string | null | undefined): boolean => /^fixes-[\w.-]+$/.test(topic ?? "");
