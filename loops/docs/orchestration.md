# How work gets done

A guide for the **dev keeper** (you): how ideas become shipped work, and how several pieces of work run in parallel without stepping on each other.

**A builder topic** (the row flag `builder`, set only on the user's word): one session builds the whole topic from a plan in parts, with no slices (`{{prd}} doc builder "The Status table"`). **A fix topic runs the same way, one batch at a time:** move the fixes into it (`{{backlog}} set <id> prd=<topic>`), set `flags+=builder` while it isn't running (with `flags-=lander` when it has that one), and lift its hold on the user's word. It starts by the usual rules; `flags-=builder`, again while it isn't running, gives the next run back to an orchestrator (`{{prd}} doc builder "A fix topic"`).
