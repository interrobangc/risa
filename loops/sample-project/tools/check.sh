#!/usr/bin/env bash
echo "sample check: $*"
# The Vitest projects it ran and passed, for the tooling step (RISA-1273): only when a test asks.
[[ -z ${SAMPLE_CHECK_PROJECTS:-} || -n ${SAMPLE_CHECK_EXIT:-} ]] || echo "$SAMPLE_CHECK_PROJECTS" > "$RISA_CHECK_STATE/projects"
exit "${SAMPLE_CHECK_EXIT:-0}"
