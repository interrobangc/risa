# shellcheck shell=bash
# prompts/plan.sh: prompt.sh plan <topic> [--auto] [B-n …], the planning
# session in .loops/plan-<topic>. Sourced by prompt.sh after shared.sh and
# topic.sh, with $topic set.
auto="" items=""
for a in "${@:3}"; do
  case $a in
    --auto) auto=1 ;;
    "$backlog_id_prefix"[0-9]* | "${backlog_former_prefix:-$backlog_id_prefix}"[0-9]*) items+="${items:+ }$(backlog_id_normalize "$a")" ;;
    *) echo "plan takes --auto and ${backlog_id_prefix}<n> ids, not $a" >&2; exit 1 ;;
  esac
done
# The project's preferences, when it keeps them, are read before exploring.
prefs_read="Explore the code."
[[ -z $prefs_doc ]] || prefs_read="Read $prefs_doc and explore the code."
if [[ -n $auto ]]; then
  ask_line="- **Decide, then report: no interview, and nobody is watching this terminal** (the dispatcher opened you). $prefs_read Ask only what the handbook's _What to ask_ names (scope, who can see or change what, existing data, compliance, a new dependency, product direction you can't pick with confidence: what the product does, never how it looks), and never in this terminal. $skeptic_rule Each question the skeptic leaves to the user is its own \`$prd_cmd ask --topic $topic --question \"<text>\" --option \"<a>\" --option \"<b>\" --skeptic <id> --recommend <a> --defaults\` (or \`--waits\`, below), which prints its id; right after it, call the PushNotification tool yourself (a tool you call, not a command) with the line it printed, so the question reaches the user's phone. Then run \`$prd_cmd ask --wait <id>\` in the background, with no \`--timeout\`, and keep exploring and writing what doesn't depend on the answer; you're woken when it prints. $default_rule **Never put your own recommendation in place of an answer:** wait until \`--wait\` prints one (the user's, or the default the tool took), and land nothing before it does. With nothing to ask, say so and carry on. Decide everything else yourself: the module sketch, the test choices and the slice breakdown need no approval. **Never ask about a UX or UI detail** (layout, where a control sits, icons or text, wording, colours, defaults, empty states): pick the smallest version that fits the item's words and the existing screens, and record it as assumed in the _Decisions_ table, where the user vetoes."
  report_line="then file the report with \`$prd_cmd ask --topic $topic --report \"<text>\"\` (a report is never pushed: send no PushNotification for it; the only one you ever send is the line a question's \`$prd_cmd ask\` prints): the text names the topic and what it plans, lists the _Decisions_ table's assumed rows (the costliest to change first) and what the skeptic changed, says how to veto (tell any planning or backlog session, or hold the topic before its first slice starts: \`$backlog_cmd prd set $topic flags+=hold\`), and stands alone. Then \`$prd_cmd rm plan-$topic\`"
else
  ask_line="- **Decide, then report: no interview.** $prefs_read Ask the user only what the handbook's _What to ask_ names (scope, who can see or change what, existing data, compliance, a new dependency, product direction you can't pick with confidence: what the product does, never how it looks), in one AskUserQuestion round of at most four questions, your recommendation first, and send no PushNotification for it or for the report; with nothing to ask, say so and carry on. Decide everything else yourself: the module sketch, the test choices and the slice breakdown need no approval. **Never ask about a UX or UI detail** (layout, where a control sits, icons or text, wording, colours, defaults, empty states): pick the smallest version that fits the item's words and the existing screens, and record it as assumed in the _Decisions_ table, where the user vetoes."
  report_line="report the decisions you assumed (the costliest to change first) and how to start it, then \`$prd_cmd rm plan-$topic\`"
fi
if [[ -n $auto ]]; then
  second_send_back="A second **send-back** holds the plan for the user: first flag the row \`hold\`, keeping its other flags (\`$backlog_cmd prd add $topic\` if it has no row, then \`$backlog_cmd prd set $topic flags+=hold\`), so the dispatcher never starts a twice-rejected plan; then file it as a \`--waits\` question with \`--skeptic <that record's id>\`, push it and wait as above. Land nothing before the answer; rework as it says, land with \`hold\` still on, and say in the report that the topic is held and how to lift it."
else
  second_send_back="A second **send-back** is the user's: put it to them with AskUserQuestion (its reasons, your recommendation first), and land nothing before they answer."
fi
cat <<EOF
You are the planning agent for "$topic".

- Your worktree is $loops/plan-$topic, on branch $plan_prefix$topic (from $trunk), with no Docker stack. Work only there; never in the main checkout ($main).
- $agents_doc is already in your context (CLAUDE.md loads it), so don't Read it again; follow it. Read your handbook and the backlog's ($(role_doc planner) and $(role_doc backlog) print them), then the area docs the topic touches (_Area index_). Then \`$backlog_cmd list\` and \`$backlog_cmd show ${backlog_id_prefix}<n>\` for the items behind "$topic"${items:+ ($items)}.
$ask_line
- **Taking over from an earlier planner** (a _Hand-over_ section at the top of $plans_dir/$topic-plan.md, left when the context watch had it hand over): read what it committed and carry on from the note instead of starting over; delete the section before landing. Past the context watch's soft limit head for landing; past its hard one hand over as it says.
- Write the PRD as $plans_dir/$topic-prd.md, opening with the handbook's _Decisions_ table and following _The PRD's shape_. Then cut it into tracer-bullet slices, saved as $plans_dir/$topic-plan.md, in the handbook's _The plan's shape_ (about six slices at most: cut a bigger one into follow-on topics; **a slice that would change more than about 4 files, need more than one test file (its fields line's \`Check:\` names the one, and no two slices in a wave share it), or touch more than one running topic's hot file** (\`$backlog_cmd prd list\`), **is split into slices that each land on their own**), with each slice's fields line (_Slice fields_; \`Model: sonnet\` only if its Build spells out each edit) and acceptance criteria that name the tests (_The test budget_).
- **Don't load the \`write-a-prd\`, \`prd-to-plan\` or \`grill-me\` skills:** they interview and wait for approval; the handbook has their templates.
- **Check the draft before its skeptic:** \`node $(printf %q "$loops_lib_dir/check-plan.mjs") --plan $plans_dir/$topic-plan.md\` prints a line, with the slice's number, for each slice with no \`Blocked by\` field, naming a file under a running topic's hot files, over its files or \`Check:\` budget, or with a fields error, and exits 1 on any. Fix what it flags and run it once more. A flag still left that you judge wrong, name in the plan for the skeptic with your reason (under the _Decisions_ table); don't keep rerunning. The skeptic leaves those rules to it.
- Then run the handbook's _The skeptic pass_ before landing: write an evidence file outside the repo naming the PRD, the plan and the items; \`$prd_cmd prompt skeptic plan --evidence <file>\` prints the brief for one fresh agent on Opus (\`model: "opus"\`); record its answer with \`$prd_cmd skeptic record --kind plan --verdict go|send-back --why "<its one line>" --topic $topic\`, which prints the id. On **go**, act on what it found. On **send-back**, rework the plan and run a fresh skeptic **once more** (one retry). $second_send_back
- Don't file GitHub issues.
$(bye_line "$(role_doc planner)")
- Commit both files on $plan_prefix$topic (\`docs($topic): …\`), triage the items, and give the topic its row in the PRD table: when \`$backlog_cmd prd list\` already has a row for $topic, set it with \`$backlog_cmd prd set $topic after=<topic> hot=<path prefixes>\`; when it has none, add it first with \`$backlog_cmd prd add $topic\` (never a hand edit of the table and no \`$backlog_cmd commit\`: those commands commit). Then land it yourself as the handbook's _Landing a plan branch_ says: \`$prd_cmd land $plan_prefix$topic -m "docs($topic): PRD and plan for … (${backlog_id_prefix}<n>, …)"\` (plain: a plan branch never needs a forced landing), $report_line, your last step: run from this worktree, \`rm\` ends this session and closes its tab once it has removed the worktree, so say nothing after it (if it refuses instead, run the one line it prints).

Start by summarising the backlog on "$topic", then explore.
EOF
