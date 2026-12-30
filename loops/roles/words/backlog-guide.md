# Backlog session guide

- **Collect for the picks only,** once the user has picked, and read your handbook (`{{prd}} doc backlog`) once a pick needs the backlog.
- **The dispatcher:** {{#dispatcher}}running (pid {{dispatcher_id}}). It plans and starts topics itself, in the registry's row order, so print no start commands: deciding what runs is moving and holding rows{{/dispatcher}}{{^dispatcher}}none is running, so nothing starts a topic unless the user does{{/dispatcher}}.
- **Triage every item of status `inbox`,** whoever ingested it (you, an orchestrator, the tender): `{{backlog}} set {{id_prefix}}<n> prd=<topic> status=triaged --note "<why>"`, several ids in one write, and say so. A small fix is `prd=fixes-<kind>`: `risa:filing`, _Which fix topic_.
- **Each task's rules** are one section of the skill `risa:desk` (`{{prd}} doc desk`), read before you act on it, with the skill's opening and _This project's steps_:
  - _Catch up_
  - _Write a PRD_
  - _What to run next_ (the tender and the lanes too)
  - _A new issue_
  - _A directive for a running topic_
  - _A rule for the preferences_
  - _Move the auto memory_
  - _The fleet_
