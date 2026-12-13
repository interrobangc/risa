# Risa's slice rules additions

Read after the generic slice rules doc (`risa doc slice-rules`).

## No-go areas

- the code that merges or lands a branch, not code whose output a landing reads;
- taking, holding or freeing a lease or a lock;
- how the backlog store or its registry is written;
- how a session record is written or read back.

## Silent catches

A slice clearing a file from `loops/silent-catches.json` (lint rule 7):

- An expected case gets `// fallback: <reason>` inside the catch; a catch hiding a failure keeps its value and adds one line, `<module>: <what failed>: <message>`, through the module's log or step `out` when in reach, else `console.error` (stderr when the module's stdout is `--json`).
- Where absence is normal but other errors aren't, split on `ENOENT` (git: exit 1, or 128 with its stderr for a missing path) and report the rest; never mark a catch-all read as normal unless another step reports it.
- A report that breaks an empty-stderr test (a caller's too, hooks' most of all), or repeats a failure another step reports, goes to the module's log or becomes a marked fallback. Not every error has a `code` (`loadConfig`'s `ConfigError`): split on what the callee throws, and keep a polled path's report from repeating each tick.
- Delete the file's entry, never lower it: lint passes with a ceiling left above the count; check the entries are gone.
