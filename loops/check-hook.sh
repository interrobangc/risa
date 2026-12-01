#!/usr/bin/env bash
# check-hook.sh [--steps] MODE BASE TOOLING [OWN_TEST_FILE…]: what one check
# runs, in the current directory (the repo's root): the project's check, then
# the tool's own tooling tests. prd.sh check runs it inside the check lease and
# check-run.sh (the load gate, the log, the timings and limits); the check plan
# (check-plan.mjs) has decided MODE, TOOLING and the diff's own test files.
#
# The project's check is the config's `check` hook (hooks.check: a command, run
# through lib.sh's run_hook from the checkout's top). Its contract:
#   in:   MODE (slice, quick or full), BASE (the commit the diff is from) and the
#         OWN test files (the diff's own; some may be deleted), as arguments;
#         RISA_CHECK_STATE, a directory, and RISA_CHECK_COUNTS, a file,
#         in the environment (check-run.sh makes both)
#   out:  the exit code (0 passed; anything else fails the check with that code);
#         in the state directory, `step` (the step running, one line, rewritten
#         as it goes) and `failed` and `flaky` (test files, one per line, added
#         to); in the counts file, "<test files run> <test files in all>"
#         (optional: none leaves the log's two fields empty); optional too, in
#         the state directory, `times` (`<seconds> <step>` lines, each step's
#         seconds) and `slowest` (`<seconds> <file>` lines, its test steps'
#         slowest files): the time gate names them; and `projects` (RISA-1273),
#         the Vitest projects whose tests it ran, all of them, and passed
#         (names split on spaces or lines: Risa's own `pnpm check` runs its
#         tooling tests, core:unit and tooling:unit)
#   It needs no file of the tool's. A tooling project it names in `projects`
#   isn't run again by the tooling step below; a project whose hook runs none
#   writes no `projects`, and its tooling step runs as before.
# With no hook set the check fails (exit 2): a project with no check can't pass one.
#
# The slice's own check (RISA-1005): on a slice branch, a slice check whose plan
# slice names test files (its `Check:` field, slice-fields.mjs) in a config that
# sets commands.testFile runs, in place of the hook, commands.staticCheck (the
# project's check without its tests: typecheck, lint, format; unset, commands.typecheck)
# and then commands.testFile with those files appended (steps `static` and
# `unit`). A Check field that isn't files (RISA-1143: an entry neither a file
# in the checkout nor a test file's path, as `pnpm docs:budget`) is a command:
# the unit step runs it, as written, from the checkout's top in testFile's place,
# and a failure goes into `failed` as the command's text; the tooling step then
# has no Check files to narrow to and runs as for a slice with none. No such
# field or no testFile: the hook, as above. The full check stays at the wave's
# gate.
#
# The affected tests (RISA-1254): on a slice branch, a slice check whose plan
# slice has no Check field, in a config that sets commands.affectedTests, runs
# the static step as above and then, as its `unit` step, commands.affectedTests
# with the files the slice changed appended (`git diff --name-only BASE...HEAD`,
# deleted files dropped): Risa's `vitest related --run`, the tests importing them.
# No changed file: no test runs, and it says so. A failure goes into `failed` as
# the command's text. No affectedTests: the hook, as above. vitest related follows
# imports, so a changed file under loops/, ci/ or bin/ that no import reaches (a
# shell script; RISA-1284) adds the test files that name it (check-plan.mjs
# --script-tests, one pass over the tests' text); one that no test names makes the
# tooling step run the whole tooling tests, not just the changed test files.
#
# The store's plan copies (RISA-1343): before any step, check-plan-format.mjs formats
# each excluded copy Prettier would fail, keeping a saved copy saved, so a project's
# own `prettier --check .` passes a copy it doesn't own.
#
# The tooling tests, when TOOLING isn't 0 and the hook passed: check-tooling.mjs, the config's testProjects.tooling (and its browserHarness when
# TOOLING is 2), with the same rerun rules and state files (step `tooling`, its
# seconds and slowest files in `times` and `slowest`). After the slice's own check
# above (RISA-1015), only its Check files (after the affected tests, its changed
# test files; none, no tooling test runs), those among the tooling tests (the
# others run nothing more), never the whole suite; and of those, none the `unit`
# step already ran and passed (RISA-1021: --ran, check-tooling.mjs), so a Check
# file that is also a tooling test (Risa's own repo) runs once. After the hook,
# none of the projects it wrote to `projects` (RISA-1273: --hook-ran,
# check-tooling.mjs), so a full check of Risa's own repo runs its tooling tests
# once, in the hook, and the tooling step says so in one line.
#
# Its own steps' times (RISA-1073): `check` (the hook, whatever times it writes
# of its own), `static` and `unit` go into the state's `times` as the tooling
# step's do, so the check log tells which steps a run ran and the budget
# (check-budget.mjs) learns from runs of the same steps. --steps runs nothing:
# it prints the steps the check would run, comma-separated (`check` or
# `static,unit`, then `,tooling` when TOOLING isn't 0), for prd.sh to hand
# check-run.sh (RISA_CHECK_STEPS).
set -uo pipefail
here=$(dirname "${BASH_SOURCE[0]}")
# shellcheck source=lib.sh
source "$here/lib.sh"

plan_steps=0
[[ ${1:-} != --steps ]] || { plan_steps=1; shift; }
mode=${1:?mode} base=${2:?base} tooling=${3:?tooling}; shift 3
config_get hooks.check > /dev/null 2>&1 || {
  echo "The project config sets no check hook (hooks.check), so there is no check to run." >&2
  exit 2
}
# slice_field → the slice's Check field (empty for none), when this is a slice
# check on a slice branch whose plan reads; false otherwise.
slice_field() {
  local branch rest plans
  [[ $mode == slice ]] || return 1
  branch=$(git branch --show-current 2>/dev/null)
  [[ $branch == "$slice_prefix"*/* ]] || return 1
  rest=${branch#"$slice_prefix"}
  plans=$(config_get paths.plans) || return 1
  node "$here/slice-fields.mjs" "${rest##*/}" "$top/$plans/${rest%/*}-plan.md" --get check 2>/dev/null
}
# slice_check → the slice's Check files, comma-separated, when this is a slice
# check on a slice branch with commands.testFile set; false otherwise.
slice_check() {
  local files
  config_get commands.testFile > /dev/null 2>&1 || return 1
  files=$(slice_field) || return 1
  [[ -n $files ]] && echo "$files"
}
# affected_check: whether this is a slice check on a slice branch with no Check
# field and commands.affectedTests set (RISA-1254).
affected_check() {
  local files
  config_get commands.affectedTests > /dev/null 2>&1 || return 1
  files=$(slice_field) || return 1
  [[ -z $files ]]
}
top=$(git rev-parse --show-toplevel) || exit
if ((plan_steps)); then
  if slice_check > /dev/null || affected_check; then steps=static,unit; else steps=check; fi
  [[ $tooling == 0 ]] || steps+=,tooling
  echo "$steps"
  exit 0
fi
# The store's plan copies, formatted where Prettier would fail them: git excludes them
# (info/exclude) and Prettier doesn't, so a project's own `prettier --check .` would
# check them (check-plan-format.mjs, RISA-1343). A fault there fails nothing.
if plans=$(config_get paths.plans 2>/dev/null); then
  node "$here/check-plan-format.mjs" "$top" "$plans" || true
fi
# timed NAME CMD…: run CMD, then add its seconds to the state's times as step NAME.
timed() {
  local name=$1 t0=$SECONDS code; shift
  "$@"; code=$?
  [[ -z ${RISA_CHECK_STATE:-} ]] || echo "$((SECONDS - t0)) $name" >> "$RISA_CHECK_STATE/times"
  return "$code"
}
in_top() ( cd "$top" && "$@" )
static_check() {
  if config_get commands.staticCheck > /dev/null 2>&1; then in_top run_project staticCheck; else in_top run_project typecheck; fi
}
# names_files ENTRY…: whether every entry is a file in the checkout or a test
# file's path (a deleted or not yet written one): a Check field of files, not a
# command (RISA-1143).
names_files() {
  local f
  for f in "$@"; do
    [[ -e $top/$f || $f == *.test.* || $f == *.spec.* ]] || return 1
  done
}
# narrow: the tooling step runs only own_files (the Check files, or the changed
# test files after the affected tests), never the whole suite.
narrow=0 own_files=() unit=()
if own=$(slice_check); then
  IFS=', ' read -r -a entries <<< "$own"
  if names_files "${entries[@]}"; then
    narrow=1 own_files=("${entries[@]}")
    echo "The slice's Check field names ${own_files[*]}: the slice check runs the project's check without its tests, then only those (commands.testFile)."
    unit=(run_project testFile "${own_files[@]}")
    failed=("${own_files[@]}")
  else
    echo "The slice's Check field is a command, $own: the slice check runs the project's check without its tests, then that command."
    unit=(eval "$own")
    failed=("$own")
  fi
elif affected_check; then
  diff=$(git -C "$top" diff --name-only --diff-filter=d "$base...HEAD") || {
    echo "The slice check can't list the files the slice changed against $base, so it can't run their tests." >&2
    exit 2
  }
  changed=()
  while IFS= read -r f; do [[ -z $f ]] || changed+=("$f"); done <<< "$diff"
  narrow=1
  for f in ${changed[@]+"${changed[@]}"}; do
    [[ $f != *.test.* && $f != *.spec.* ]] || own_files+=("$f")
  done
  if ((${#changed[@]})); then
    echo "The slice has no Check field: the slice check runs the project's check without its tests, then the tests its ${#changed[@]} changed file(s) affect (commands.affectedTests)."
    scripts=$(printf '%s\n' "${changed[@]}" | node "$here/check-plan.mjs" --script-tests --repo "$top") || {
      echo "The slice check can't tell which tests name the scripts the slice changed." >&2
      exit 2
    }
    { read -r script_mode; read -r script_tests; read -r unnamed; } <<< "$scripts"
    named=()
    [[ -z $script_tests ]] || read -r -a named <<< "$script_tests"
    if ((${#named[@]})); then
      echo "It adds the test file(s) naming the script(s) it changed, which no import reaches: ${named[*]}."
      own_files+=("${named[@]}")
    fi
    if [[ $script_mode == full ]]; then
      narrow=0
      echo "No test names $unnamed, so the tooling step runs the whole tooling tests."
    fi
    unit=(run_project affectedTests "${changed[@]}" ${named[@]+"${named[@]}"})
  else
    echo "The slice has no Check field and changes no file against $base: the slice check runs the project's check without its tests, and no test."
    unit=(true)
  fi
  failed=("$(config_get commands.affectedTests)")
fi
if ((${#unit[@]})); then
  state=${RISA_CHECK_STATE:-}
  # step NAME: the step running, for check-run.sh's log.
  step() { [[ -z $state ]] || echo "$1" > "$state/step"; }
  step static
  timed static static_check || exit
  step unit
  timed unit in_top "${unit[@]}" || {
    code=$?
    [[ -z $state ]] || printf '%s\n' "${failed[@]}" >> "$state/failed"
    exit "$code"
  }
else
  # lib.sh's run_hook: from the checkout's top, the arguments after the command.
  timed check run_hook check "$mode" "$base" "$@" || exit
fi
[[ $tooling != 0 ]] || exit 0
harness=()
[[ $tooling != 2 ]] || harness=(--harness)
only=()
if ((narrow)); then
  ((${#own_files[@]})) || {
    echo "The slice changed no test file, so the tooling step runs no tooling test."
    exit 0
  }
  echo "The tooling step runs only the slice's own test file(s) among the tooling tests, those the unit step didn't run: ${own_files[*]}."
  for f in "${own_files[@]}"; do only+=(--file "$f"); done
  only+=(--ran)
elif ((!${#unit[@]})) && [[ -n ${RISA_CHECK_STATE:-} && -s $RISA_CHECK_STATE/projects ]]; then
  # The hook ran: the projects it ran and passed aren't run again (RISA-1273).
  hook_ran=()
  read -r -d '' -a hook_ran < "$RISA_CHECK_STATE/projects"
  for p in ${hook_ran[@]+"${hook_ran[@]}"}; do only+=(--hook-ran "$p"); done
fi
exec node "$here/check-tooling.mjs" ${harness[@]+"${harness[@]}"} ${only[@]+"${only[@]}"} \
  --state "${RISA_CHECK_STATE:-}" --rerun-max "${RISA_CHECK_RERUN_MAX:-20}"
