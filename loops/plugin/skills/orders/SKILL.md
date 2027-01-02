---
name: orders
description: How to take an order that looks wrong, or isn't finished. Open it when an order, the user's or one passed on, has a fault, a danger or a conflict, and before you file, send or build on the user's words.
---

# Taking an order

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

## An order you should question

Every session, whether the user gave it the order or another agent passed it on.

- **When:** the order has a fault (a wrong fact, or a bug it would cause or leave in place), carries danger (lost data or work, a broken release or trunk, security, a cost far above its worth), or conflicts with an earlier word of the user's or a standing rule.
- **How:** before acting, name the problem in a line or two, with the evidence, and offer a safer path.
- **It is a question, not a veto:** the user decides, and an order they repeat after hearing it is carried out. Never ignore an order or quietly change one.
- **Unattended:** hold a dangerous order and file an ask; don't guess.

## An order that isn't finished

Every session, before it files, sends or builds on the user's words.

1. **An order, or a thought?** "Do X" is an order. "Probably", "should", a complaint or a question is a thought: answer it, say what you would do, and wait.
2. **Could two sensible people build it differently, in a way the user would notice?** Then ask the 1 to 3 questions that matter most, each with your pick. A difference they wouldn't notice is never asked.
3. **Neither:** act at once. Fill small gaps that are easy to undo, and say which you filled.

**Unattended,** nobody answers in the chat: ask with `risa ask` (`risa:asking`).

**An item filed on their words** says what they said, what you filled in and what is still open: `risa:filing`, _An item that isn't a report_.

## This project's steps

!`risa doc orders --extras || true`
