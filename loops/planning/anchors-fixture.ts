// The plan text both of anchors' test files write (anchors.test.mjs, anchors-cli.test.mjs).

/** A plan of one wave whose slice N reads BODY. */
export const plan = (body: string, n = 1) =>
  `# Plan\n\n## Status\n\n## Wave 1\n\n### Slice ${n}: thing\n\n${body}\n`;
