#!/usr/bin/env node
// The live backlog, on dev in the main checkout (the paths, the trunk, the ids'
// prefix and the PRD table's heading are the project config's; this repo's below):
//   plans/inbox.md    the user's plain list: bullets under headings, no fields
//   plans/backlog.md  the tracker: ids, status, PRD, owner, commit, notes
//
//   plans/backlog-archive.md  finished items, moved out by `archive`
//
// Anyone (the user, orchestrators, PRD-writing and slice agents) runs this from
// any worktree. Every write takes a lock, edits the main checkout's copies, and
// commits onto dev (as "chore(backlog): …") only what it changed: backlog.md
// always; the inbox only for `ingest` (and `archive`, which commits just its
// own removals, never the user's uncommitted lines); the archive for `archive`.
// Every write also recomputes the derived statuses from local refs (no fetch).
// So the list is live for everyone without merges. Reads show the main
// checkout's copy too.
//
// One command is one locked write and one commit, however many ids it takes
// (set, note, claim, release and done take several; the subject names them,
// shortened past three: "B-1, B-2, B-3 +2: note"). `claim` is all-or-nothing:
// if any id is another branch's (without --force), nothing is claimed.
//
// Every backlog commit ends with the trailer `Backlog-Tool: <command>` (and
// `Backlog-Ids: …`). A write amends dev's HEAD instead of adding a commit only
// when HEAD carries that trailer, changes only the backlog's files, has one
// parent, wasn't rewritten by hand (author and committer times match), is
// under 10 minutes old, isn't contained by any other ref (a prd/ branch that
// merged dev, origin/dev, a tag, a stash) or detached worktree, isn't an item's
// commit, and is still the HEAD read at the start of the write. Otherwise it
// makes a new commit. The amended commit's parent is HEAD's parent, its
// subject lists every id, its body keeps each write's lines, and the ref
// update still compares against the HEAD it read (backlog/amend.ts).
//
//   backlog ingest                      file new inbox bullets (status inbox), tag them (B-n);
//                                            runs the pickup (`dev-sync`) first, outside the lock
//   backlog inbox                       show inbox bullets not filed yet (origin/dev's copy
//                                            merged with the working copy)
//   backlog inbox add <type> <text…> [--details TEXT] [--anyway]
//                                            a bullet at the end of the type's section, on origin/dev;
//                                            a look-alike (items, unfiled lines) stops it (exit 3)
//   backlog inbox move <words…> <type>  an unfiled bullet (its words must find one) to another
//                                            heading, on origin/dev; a filed one names its `set` line
//   backlog inbox edit <words…> --to TEXT [--details TEXT]
//                                            reword an unfiled bullet in place (--details replaces its
//                                            detail lines, "" drops them); a filed one is refused
//   backlog inbox remove <words…>       an unfiled bullet and its details out, on origin/dev;
//                                            a filed one is refused
//   backlog inbox to-repo <git url>     move the trunk inbox to a private inbox store (gh must say
//                                            private): its unfiled lines into <name>.md there, then
//                                            one commit on origin/dev sets `inbox` and removes the
//                                            trunk inbox (backlog/inbox-move.ts); refused once set
//
// The inbox commands write through the origin writer (backlog/origin.ts):
// a commit built on origin/dev's tip, changing only the inbox, pushed without
// force (retried on a new tip, five tries), touching no working tree, index or
// HEAD; unpushed backlog commits of local dev go first. Then the pickup, best
// effort: a busy main checkout only prints why it skipped. BACKLOG_PICKUP=off
// skips the pickup (tests).
//
// With the config's `inbox` group (an inbox store, loops/store/private-store-write.ts), the inbox
// commands and the list act on the project's store file instead (backlog/inbox-commands.ts):
// same arguments, refusals and look-alike stop, one store commit each ("on <repo> <file>
// as <sha>"), no trunk commit and no pickup. `ingest` files the store file's new lines
// (each item's inbox note ends with the line's key, `(inbox key <hex>)`; a key already
// filed is skipped, so a rerun after a crash files nothing twice), then pushes trunk's
// backlog-only commits and removes, in one store write, every line whose key origin's
// trunk holds. The doctor names a filed line still in the store (--fix: that last step).
//
// With `inbox.planning` too (config.ts's planningStore), the backlog and archive live in
// the inbox store, `<store>/backlog.md` and `<store>/backlog-archive.md`, not on the
// trunk: reads go through the backlog's home (backlog/backlog-home.ts), and a write is
// one store commit (its writeBacklog), CHANGE run on the store tip's copies, again on a
// new tip when another machine pushed first; it prints once, after the push. The
// message is a trunk commit's (subject, `By:`, `Statuses from git:`, the trailers). No
// trunk commit, amend or pickup, and the main checkout's branch and merge don't matter.
// `ingest` files the store inbox's lines and drops the filed ones in that same commit;
// `doctor --fix` drops filed lines left there the same way. `ci-file` writes its items
// to the store and a changed quarantine list alone as a trunk commit. `commit` has
// nothing to commit. Derived statuses still come from the main checkout's local refs.
//
// On the hub (fleet-backlog: the switch file `<folder>/backlog-on-hub.json` in the store),
// the same commands read and write the hub's rows through the same home: a write takes no
// lock (but ci-file's trunk commit) and fetches nothing; only ingest and doctor --fix read
// the store inbox. `path` names the hub, `commit` has nothing to commit. A hub down, too
// old, or not configured here ends the command in one line, exit 69, nothing read or written.
// The six queueing commands (add, note, set, done, claim, release) there always go through
// the filing queue (backlog/backlog-queue.ts, `<main>/.loops/.backlog-queue`): the entry
// is written first, then the queue filed in number order, this entry last (drainQueue).
// Filed: the usual output. Not filed: `queued f<n>: <the command> (…)`, exit 0. Every other
// command there files the queue first when it holds an entry, waiting for no one.
//   backlog to-store                   move the trunk's backlog, archive and plans to the inbox store
//                                            (gh must say private; the store holds neither yet):
//                                            one store commit, then one commit on origin/dev sets
//                                            inbox.planning and removes both (backlog/backlog-move.ts);
//                                            then the plans of every topic not running or being
//                                            planned (backlog/plans-move.ts), one store and one trunk
//                                            commit. With inbox.planning already set, the plans only.
//   backlog to-hub [--refreeze]        move the store's backlog and archive to the hub, once per project:
//                                            copied, read back and compared byte for byte, then the switch
//                                            file beside them (backlog/backlog-to-hub.ts); the git files
//                                            stay, frozen. Refused (exit 1) without a hub, the hub down or
//                                            old, from a checkout, or while the project's dispatcher runs an
//                                            older release; --refreeze records the frozen files' new hashes
//
// The switch-over guard: with an `inbox` group and the setting off, a write first checks
// the store (best effort: unreachable, the last fetched copy, else it goes ahead); when the
// project's backlog is there (a move this checkout hasn't pulled), it refuses, naming the
// pickup. The doctor names local backlog commits not on origin/dev once origin/dev's
// config sets the key: stranded, to redo after the pickup.
//   backlog list [--all] [--prd P] [--status S] [--type T] [--owner O] [--json [--notes]]
//                                            --notes: the JSON rows keep each item's notes
//                                            (a slice brief reads its slice's item, RISA-3256)
//   backlog show B-n                    finds archived items too (list --all lists them)
//   backlog similar <text…> [--json]    open and archived items that look like it (read only);
//                                            --json: each with its score, commit and exact (the
//                                            same title or signal tag, else null)
//   backlog add <type> <title…> [--prd P] [--status S] [--note TEXT] [--notify PROJECT] [--anyway]
//                                            a look-alike prints it and files nothing (exit 3)
//                                            unless --anyway; ingest always files, and notes them;
//                                            --details TEXT is --note's other name (inbox add's);
//                                            a waiting item into a topic with no PRD row, or a done
//                                            (retired) one, is refused (RISA-1623; set prd= the same)
//   backlog set B-n… key=value… [--note TEXT] [--archived]   keys: status type title prd owner commit notify waits
//                                            several ids take the same fields in one write: one call, not one per item;
//                                            --note (or a note=TEXT pair, alone too): each item gets the note, in the same commit;
//                                            waits=<id> blocks the item (status blocked) on an item, an ask (a<n>) or a message (m<n>); waits= or another status unblocks it
//                                            notify+=<project> adds one to the notify list once, keeping the others;
//                                            notify-=<project> removes it (the last one gone, the field is dropped)
//   backlog note B-n [B-n…] <text…> [--archived]   ids after the first need the B- prefix
//                                            --archived: change archived items in place (they stay archived)
//   backlog reopen B-n --why <text>     a finished item (archived too: moved back) to triaged, commit
//                                            and owner cleared, topic kept, a "Reopened" note; an open
//                                            (inbox, triaged, in-progress) one is refused
//   backlog claim B-n… [--as OWNER] [--force]   owner defaults to your branch
//   backlog release B-n…
//   backlog done B-n… [--commit SHA] [--archived]   work merged into its PRD branch (default:
//                                            your HEAD); an item whose commit is already on the
//                                            trunk keeps it unless --commit is given;
//                                            --archived as for set and note
//   backlog hotfix-landed <branch> <tip>   after land merged a hotfix: each in-progress item its commit
//                                            subjects name, whatever topic owns it, gets that commit (landed
//                                            from git), owner cleared, one commit; prints "landed: <ids>|none"
//   backlog refresh [--no-fetch]        write the derived statuses (landed, staging, live)
//   backlog commit [message]            commit hand edits of the files (backlog.md normalised)
//   backlog doctor [--fix]              check the backlog; exit 1 on findings; --fix the safe ones
//   backlog unblock [--dry-run] [--json] [--tell]   each blocked item whose wait landed (staging,
//                                            live; another project's: finished there) or was dropped
//                                            to triaged, waits cleared, with a note, in one commit; an
//                                            ask dismissed, or answered to park it: to the inbox, prd cleared
//                                            (backlog/unblock.ts); other projects' items from the fleet's
//                                            digests; one it can't read stays blocked; --tell: one message
//                                            to the project's backlog session naming the flipped items
//   backlog archive [B-n…]              move landed, staging, live and dropped items to the archive
//                                            (with ids only those; one that isn't finished refuses all)
//   backlog path
//   backlog ci-file [--push]            `ci`'s filing: JSON findings on stdin, one
//                                            commit with scripts/ci/quarantine.txt (ci/filing.mjs)
//
// A topic's plan in the inbox store (with `inbox.planning`; backlog/plan-copy.ts): the
// pulled copy is the files under <dir>/<paths.plans>, excluded from git, their store
// blobs recorded in the worktree's git dir as the base. A repo topic reads as today.
//   backlog plans pull <topic> [--dir D]   the store's copies into D (default: this worktree);
//                                            refuses over a copy that differs from its base; --new:
//                                            a topic in neither the store nor the repo gets an empty base
//                                            (a fixes-* one an unsaved plan skeleton);
//                                            --keep: a copy that differs stays, an unsaved edit over the store's
//   backlog plans save <topic> [-m M|--message M] [--dir D] [--drop]   the changed files, one store commit;
//                                            refuses when the store's copy changed since the pull, or when
//                                            a heading of the store's copies is in none of the files after
//                                            it (a dropped section; --drop: meant to go)
//   backlog plans status <topic> [--dir D]   saved, unsaved: <kinds> (exit 1) or in the repo
//   backlog plans show <topic> <prd|plan|history> [--ref R]   the text (exit 1: missing)
//
// The preferences (paths.preferences; their home is backlog/prefs-home.ts, the pulled
// copy backlog/prefs-copy.ts): with the store home, the doc's copy in a worktree.
//   backlog prefs pull [--dir D]   the store's copy into D's paths.preferences, excluded from git;
//                                            refuses over an unsaved copy; the repo home: nothing
//   backlog prefs save [-m M|--message M] [--dir D]   the changed copy, one store commit; refuses when
//                                            the store's copy changed since the pull; the repo home:
//                                            commit it on the branch
//   backlog prefs show [--dir D]   the doc by its home: the store's, else D's file (exit 1: none)
//
// The project's Claude memory through its store (backlog/memory-copy.ts): the memory
// folder of the main checkout, as one file in the store; RISA_MEMORY_SYNC=off: nothing.
//   backlog memory sync [--config-dir D] [--when start|end] [--quiet]   both ways under a lock: the
//                                            store's file in one commit, then the local files, then
//                                            the base; --when (session.sh): no store read when the
//                                            files match the base (start: and it was read under ten
//                                            minutes ago); --quiet prints only a failure
//   backlog memory status [--config-dir D]   what a sync would do, and the conflict copies open
//   backlog memory retire [--config-dir D] [--undo]   retires the project's auto memory for every
//                                            machine (backlog/memory-retire.ts): a full sync, then
//                                            the marker in the store; --undo turns it back; exit 2:
//                                            refused, nothing written
//   backlog memory notice   the backlog prompt's line (entries to move, or late ones) or nothing; exit 0
//
// The PRD registry (the "## PRDs" table; row order is the priority; backlog/registry.ts):
//   backlog prd list [--json] [--fetch] [--pending|--all]   each topic with its worked-out state (not
//                                            the archived ones), from the store's last fetched copy (--fetch:
//                                            fetch it first); the done rows left out, then their count
//                                            (--all: listed; --json: always), and a hot-file list past
//                                            HOT_SHOWN + 1 cut to its first HOT_SHOWN and a count (prd show
//                                            has it whole; RISA-1999); --pending: only rows neither done nor
//                                            held, no hot files, then a count of the rest (RISA-1969);
//                                            --json --items: { rows, items, blocked }, the open items'
//                                            id, status and prd (an in-progress one's notes too) and
//                                            the blocked count unblock reads (the tick's one read, RISA-3725);
//                                            with --digest too: each item's every field, and `closed`,
//                                            the ids left out (archived, live, dropped; RISA-3734)
//   backlog prd show <topic> [--json]   one topic's row, archived or not
//   backlog prd add <topic> [--first|--last|--before T|--after T] [flags=… after=… hot=… notes=…]
//                                            an archived standing topic is brought back: its row, not
//                                            done, its other cells kept, then the pairs applied; any
//                                            other archived topic is refused (RISA-3593)
//   backlog prd set <topic> flags=… after=… hot=… notes=…   comma-separated; — clears
//                                            hot=context:<name> claims a whole context of the repo's
//                                            context map, its folder and listed modules (RISA-1908);
//                                            an unknown name is refused; --json rows add hotPaths, the
//                                            claims as paths, worked out when listed, never stored
//   backlog prd set <topic> flags+=hold | flags-=hold   adds or removes flags, keeping the others
//   backlog prd set <topic> flags+=hold why="<reason>"   a hold with its reason and today's date
//                                            (list prints it under the row); clearing the hold clears it
//   backlog prd set <topic> flags-=hold why="<word>"   a lift with its word (the user's, dated): the
//                                            commit reads "hold lifted: <word>"; the row keeps none
//   backlog prd set <topic> review="<hash> <skeptic id> <date>" | review=—   a design review's go (skeptic record sets it)
//   backlog prd move <topic> --first|--last|--before T|--after T
//   backlog prd archive                 move done rows (but one with a prd/ worktree) to the archive's
//                                            PRD table; the rows left drop them from After
//   backlog prd sweep <topic>           its in-progress items to landed with a close-out note, one
//                                            commit; prints "swept: <ids>" or "swept: none" (no write)
//
// Env: BACKLOG_BY (who's writing; default your branch, or git user.name on dev),
// BACKLOG_BRANCH (default the config's trunk), BACKLOG_REMOTE (default origin).
//
// The code is in strict TypeScript modules (RISA-3903): backlog-cli.ts is the entry.

// Started from a project's node_modules with no ts hook (CI's filing, check-plan), Node strips
// no types: the hook first, then the .ts (a static import would be linked before it).
if (import.meta.url.includes("/node_modules/")) await import("../loops/commands/ts-hook.mjs");
const { runBacklog } = await import("./backlog-cli.ts");
await runBacklog();
