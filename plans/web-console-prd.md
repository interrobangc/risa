# PRD: Risa's side of a phone console: signed console messages, the backlog prompt that trusts them, and agent labels (web-console)

Backlog item RISA-1215. The user, 2026-11-29: "The claude iphone app is painful"; "installed pwa if it will give me push. all three"; then, on its plan: "Can we move this to a separate git repo and project in risa?" The console itself (its server, page, web push, views and chat) now lives in its own repo outside this one; Risa keeps what changes how Risa reads a console message, and one field the console shows. "Do NOT write heavy browser tests." Held: the build waits for the user.

## Decisions

| Decision                                                                                                                                                                                                                                                                                                                                                                                  | Why                                                                                                                               | Source  | Cost to change later |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------------- |
| The console is its own repo and Risa project; Risa keeps the signed message command, its check, the backlog prompt and a `label` field                                                                                                                                                                                                                                                    | the user's split                                                                                                                  | asked   | high                 |
| A console message reaches a project's mailbox only through `risa message --console`, which reads one JSON object `{ id, to, text, sentAt, sig }` on stdin and writes it with `via: "console"`, `from.session` `console`; `to` must be `backlog`; `sig` is HMAC-SHA256 over `id`, `to`, `text` and `sentAt` with the key file `console.key` in `RISA_CONSOLE_DIR`, else `~/.risa/console/` | one documented contract instead of the console writing Risa's mailbox file; the skeptic (s93) found an unsigned version forgeable | assumed | medium               |
| The printed form shows `from the user (console)` only when the signature verifies; a `via` claim that doesn't, or with no key file, prints as a peer's message with `(unverified console claim)`; nothing is dropped                                                                                                                                                                      | a forged claim never reads as the user                                                                                            | assumed | low                  |
| The backlog prompt takes a verified console message as the user's word, and relays questions in console mode while the user writes from it (as Risa's earlier plan for the console had it)                                                                                                                                                                                                | carried                                                                                                                           | assumed | medium               |
| `context --all --json` rows gain `label`: the session's flavor label under the machine's flavor, `null` under `none`                                                                                                                                                                                                                                                                      | the console titles agents by it (the user, 2026-11-29) and has no other way to read it                                            | assumed | low                  |
| No `risa console` command                                                                                                                                                                                                                                                                                                                                                                 | the console runs from its own repo                                                                                                | assumed | low                  |

## Problem

A console outside Risa can't write a message Risa trusts as the user's, nor learn an agent's flavor label, without reaching into Risa's own files.

## Solution

`risa message --console` takes a signed console message and files it; `messages` prints it as the user's only when its signature checks out; the backlog prompt acts on it as the user's word; `context --all --json` carries each session's label.

## User stories

1. As the console, I want to hand a signed message to a project's backlog session through a Risa command, so that I never write Risa's files.
2. As the backlog session, I want to know a console message is the user's own word, and to relay questions where the user is, so that I act on it and they answer in the chat.
3. As the user, I want a forged console claim to read as a peer's message, so that nothing speaks as me.
4. As the console, I want each session's flavor label in `context --all --json`.

## Implementation decisions

- **`loops/message.mjs`**: `--console` reads stdin, checks the shape (`to` `backlog`, text within `MAX_TEXT`, `sentAt` ISO 8601, `sig` 64 lowercase hex), and files it in the project's own mailbox with `createMessage` (its own `m<n>` id and `to` the project, as any message) from `{ project: <this project>, machine: <this machine>, session: "console" }`, plus `via: "console"` and `console: { id, to, sentAt, sig }`, the signed fields kept as sent; a second `--console` with a `console.id` already in the mailbox files nothing and says so (exit 0); a bad shape exits 1 with one line. It does not verify. `formatMessages` here prints the listing's form the decisions say.
- **`loops/messages.mjs`**: pure `verifyConsole(message, key)`: the HMAC-SHA256 over the UTF-8 bytes of `JSON.stringify([console.id, console.to, text, console.sentAt])` with the key (the 32 bytes the key file's 64 hex characters decode to), compared timing-safe with `console.sig`; the key reader (`RISA_CONSOLE_DIR`, else `~/.risa/console/`, file `console.key`; none: nothing verifies). `listMessages` and `readAll` keep `via` and `console`.
- **`loops/context.mjs`**: the tool-call hook's note (`messagesNote`, `deliverMessages`) prints a verified console message as `from the user (console)` (the user's word, not advice) and an unverified claim with `(unverified console claim)` (slice 1); `--all --json` rows gain `label` from `loops/session-names.mjs`'s `sessionLabel` under the machine's flavor (slice 3).
- **The backlog prompt and role doc**: as slice 2 says.

## Testing decisions

- Vitest unit tests; the prompt through `loops/prompt-golden.test.mjs` (regenerated with `-u`, its diff read). No browser tests.

## Out of scope

- The console itself (its own repo).

## Notes

- A signed message copied into the mailbox file by hand, not through `--console`, still verifies: accepted, since only a local writer could, and it replays the user's own text.

- **The shared signature test vector** (also in the console's plan): key `000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f`; `id` `m1`, `to` `backlog`, `text` `Ship the fictional widget`, `sentAt` `2026-01-02T03:04:05.000Z`; `sig` `96a0a6b3f996adfbf6bb3cadb42e8485c91e77af029be44a8e3646a500e87566`.

- A project on an older release prints a console message as a peer's advice, and refuses `--console`, until it takes the release that ships slices 1 and 2.
