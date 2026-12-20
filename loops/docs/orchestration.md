# How work gets done

A guide for the **dev keeper** (you): how ideas become shipped work, and how several pieces of work run in parallel without stepping on each other.

**A builder topic** (the row flag `builder`, which a new topic's planner's start and a fix topic's fresh run set unless `builder.default` is `false` or the row has `slices` or `lander`): one session builds the whole topic from a plan in parts, with no slices (`{{prd}} doc builder "The Status table"`). **A fix topic runs the same way, one batch at a time:** (`{{prd}} doc builder "A fix topic"`); one with `lander` stays with the lander until `flags-=lander`. **Back to slices:** `{{backlog}} prd set <topic> flags-=builder flags+=slices` while the topic isn't running; `flags-=builder` alone lasts only until its next start marks it again. Turning the setting off takes no mark off. A topic already planned the other way, parts or slices, needs `flags+=replan` too; a fix topic doesn't.
