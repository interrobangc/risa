# shellcheck shell=bash
# prompts/builder.sh: a builder topic's prompt (RISA-4686): one session builds the whole topic
# in .loops/<topic>, from a plan in parts. Its words are builder.md. Sourced by orchestrator.sh,
# which every start, reopen and rotation of a topic's session renders, when
# sessions/builder-topic.ts says the topic is a builder's: auto, resume, store_topic and
# prd_file are set there. It exits.
#
# The card goes in word for word (asks/card-section.ts, the skeptic briefs' reader), since its
# _Won't do_ stops the builder; a PRD with none gets a line saying so, and one whose card can't
# be read a line sending the builder to it there.
card=""
[[ -z $prd_file ]] || card=$(node --input-type=module -e '
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const { readCard } = await import(pathToFileURL(process.argv[1]).href);
const card = readCard(readFileSync(process.argv[2], "utf8"));
if (card) process.stdout.write(card.text);
' "$loops_lib_dir/asks/card-section.ts" "$prd_file") || card=""
if [[ -n $card ]]; then
  section card
  fill card_text "$card"
elif [[ -n $prd_file ]] && grep -q '^## Card[[:space:]]*$' "$prd_file"; then
  echo "builder.sh: $topic's card can't be read from its PRD; the prompt sends the builder to it" >&2
  section bad-card
else
  section no-card
fi
# A fix topic's builder (RISA-4689) takes a batch of its waiting items as parts and ends in a
# rotate; the section fixes-builder replaces the lines on a topic that finishes.
[[ $topic != fixes-* ]] || section fixes-builder
prefs_section
[[ -z $store_topic ]] || switch store-topic
fill bye_checks "$(role_doc builder)"
section bye
[[ -z $resume ]] || section resume
if [[ -n $auto ]]; then section run-through; else section attended; fi
print_prompt builder
exit 0
