# Risa's backlog additions

Read after the generic backlog doc (`risa doc backlog`).

## Fix topics

This repo is all tooling, so it files fixes by urgency, not by kind (the user, 2026-11-28). These rules replace the generic `fixes-<cat>` list:

- **`fixes-test`:** a flake, the test harness, a test timing out under load. Ranked apart from other fixes.
- **`fixes-urgent`:** any work the user or the backlog session (to keep the queues moving) deems urgent, of any kind: it starts before all other work and takes the next fixes lane to free (the dispatcher's rule 5). There is one urgent topic, `fixes-urgent`. A lone urgent item goes to an agent-started hotfix, not a one-item wave; `risa dispatch --wave-go fixes-urgent` forces a wave.
- **`fixes-bug`:** a fault an agent or the user meets in ordinary runs, with no cheap workaround.
- **`fixes-bug-later`:** a real fix with a workaround, rare, or only in an unusual setup.
- **`fixes-perf`** (speed and load) and **`fixes-nit`** (a small tidy users won't notice) stay as they are.

The fixes topics together hold at most the lane cap - 1 lanes, so one stays for other work. Never file into `fixes-tooling` here: it is retiring. Caretook keeps its own. When unsure between two urgencies, take the lower one; the user moves items up.
