# PRD: research-store

Items: RISA-1149. Topic `research-store`.

| Decision                                                                                                                                                                            | Why                                                                                                                    | Source                                                             | Cost to change later                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| Notes live in the inbox store under `research/<topic>.md`, one flat set shared by every project                                                                                     | the user: "They can live in the private inbox repo"; the item asks for notes readable by any project's sessions        | asked (the item's note) plus assumed (the folder and the flat set) | medium: moving notes means moving files in the store |
| The store module's file names gain one folder level; `files()` still lists only the root's inbox files                                                                              | a note must never be read as a project's inbox by ingest or `projects`                                                 | assumed                                                            | low: one module                                      |
| `risa research` is routed in `bin/risa` (like `backlog`), not in `prd.sh`                                                                                                           | `prd.sh` is a hot file of the running usage-aware-drain; `risa help` lists it once that topic lands (a follow-on line) | assumed                                                            | low: one route                                       |
| Verbs: `list`, `show <topic>`, `edit <topic>` (replace the whole note from `--from <file>` or stdin, making it if new), `append <topic>` (a dated section added on the store's tip) | the item's `[list\|show\|edit]`; `append` is the one safe for two sessions writing at once                             | assumed                                                            | low                                                  |
| `edit` is last-writer-wins: no version guard                                                                                                                                        | a guard needs state between `show` and `edit`; `append` covers concurrent writers                                      | assumed                                                            | low: an optional `--base` later                      |
| No delete or rename verb                                                                                                                                                            | a note is research, cheap to keep; deleting is state the tool removes                                                  | assumed                                                            | low: one verb later                                  |
| Topic names: lowercase letters, digits and hyphens, at most 64 characters                                                                                                           | a safe file name on every machine                                                                                      | assumed                                                            | low                                                  |
| The existing `.loops/research/fleet-prioritization.md` is not moved by the tool; the report names the one command that imports it                                                   | the tool never reads or deletes a local note on its own                                                                | assumed                                                            | low                                                  |
| Hand-over briefs name the notes they rest on (`risa research show <topic>`), never paste them; only the backlog prompt's hand-off rule changes                                      | the item: "named in hand-over briefs"; the backlog session is the one that writes research and briefs                  | assumed                                                            | low: prompt wording                                  |

**No questions asked:** no item is dropped, no config key or existing command changes, no new dependency; the store gains a folder nothing else reads.

## Problem

Research and discussion notes (the fleet-prioritization notes, say) are written by hand to a git-ignored folder in one main checkout. Another project's sessions can't read them, another machine can't either, and a session that hands off can only paste them into its brief. Putting them in a project's repo would publish private discussion.

## Solution

A `risa research` command keeps notes as Markdown files in the private inbox store, the git repo every machine with an `inbox` group already reads and writes. Any session in any configured project, on any machine, lists, reads, replaces or appends to a note by its topic name; a hand-over brief names the notes it rests on instead of copying them.

## User stories

1. As a backlog session, I want to save research notes under a topic in the private store, so that they outlive my session without landing in a project's repo.
2. As any project's session on any machine, I want to list the research topics with when each changed, so that I find what was already worked out.
3. As a session, I want to read one note by its topic, so that I pick up the thinking without the earlier session.
4. As a session adding findings while another may be writing, I want to append a dated section that is built on the store's newest copy, so that neither of us loses the other's words.
5. As a backlog session handing off, I want my brief to name the notes it relies on, so that the brief stays short and the next session reads the notes in full.
6. As the inbox and ingest, I want research notes never read as a project's inbox, so that nothing gets filed from them.

## Implementation decisions

### The store module

- A store file name is either a root name (`risa.md`, `homes.json`, as today) or one folder and a name (`research/fleet-prioritization.md`); anything else (two folders, `..`, a leading slash) is refused as today. `read` and `write` take either; `write` still changes only that one path in its commit.
- A new listing, `notes(folder, { fetch })`, returns the `.md` files in that folder at the tip, sorted, each with the date of the last commit that changed it (`{ name, changed }`); none with no clone, branch or folder.
- `files()` keeps listing only the root's `.md` files, so the research folder never shows up as a project.

### The research command

- One module behind `risa research <list|show|edit|append>`, from any folder in or out of a repo, on the store `findStoreRepo` finds; with none, it refuses with that error (exit 1).
- `list [--no-fetch]`: one line a note: topic, last-changed date (YYYY-MM-DD), and the note's first `# ` heading (empty if none), tab-separated; "no research notes" when there are none.
- `show <topic> [--no-fetch]`: the note's text; an unknown topic exits 1 naming `risa research list`.
- `edit <topic> [--from <file>]`: replaces the note with the file's text (stdin with no `--from`), making it if new; empty text is refused; unchanged text writes nothing and says so.
- `append <topic> [--from <file> | "<text>"]`: adds `## <YYYY-MM-DD> · <project> on <machine>` and the text at the end of the tip's copy (a new note starts with it); `<project>` is the current repo's config name, `—` outside one; the machine is home.mjs's `machineName`.
- Every write is one store commit, `research(<topic>): edit|append from <project> on <machine>`, through the store's `write` (fetch, rebuild on a moved tip, no force). It prints the topic and the commit's short sha; a `StoreError` exits 1 saying nothing was written.
- Topic names match `^[a-z0-9][a-z0-9-]{0,63}$`; others are refused before any git runs.

### Briefs and docs

- The backlog prompt's hand-off rule says: research worth keeping goes to `risa research`, and the brief names each note it rests on (`risa research show <topic>`), never pastes one.
- The inbox doc gains a short _Research notes_ section: where notes live, the four verbs, and that ingest never reads them.

## Testing decisions

- **The store module:** unit tests in its existing test file, on the existing bare-remote fixture: a folder path reads and writes; `notes` lists with dates; `files()` leaves the folder out; a bad path (two folders, `..`) is refused.
- **The research command:** a new unit test file running the module's CLI against a temporary bare remote and `RISA_INBOX_STORE` / `RISA_MACHINE_CONFIG` in temp folders (as the store's CLI test does): each verb, the refusals, an append built on a tip another clone moved.
- **The prompt:** the golden prompt test, updated with `-u`.
- No test reads the real `~/.risa`.

## Out of scope

- Deleting or renaming a note; a version guard on `edit`.
- Moving `.loops/research/` notes automatically.
- Listing `research` in `risa help` (a `prd.sh` line once usage-aware-drain lands) and in the README (also a hot file there).
- Per-project namespaces, search inside notes.

## Notes

- To import the existing notes once this lands: `risa research edit fleet-prioritization --from .loops/research/fleet-prioritization.md` in Risa's main checkout.
- A research write moves the store's head, so the message watchers fetch once and find no new message: harmless.
