# Extension patterns

The six ways a project customises Risa, settled with the user on 2026-12-21. Each extension point belongs to one domain, which declares it beside its code. A new special case takes one of these six, never a branch in the domain's code.

| Pattern          | Use it when                                   | Built                                                                                   |
| ---------------- | --------------------------------------------- | --------------------------------------------------------------------------------------- |
| Command hook     | the project must do or judge something        | in part: two shapes today, the one shape not yet (RISA-4775)                            |
| Declared process | something must stay running                   | yes                                                                                     |
| Data file        | the project hands over a list or table        | yes, file by file; a version in each, and the door check, not yet                       |
| Doc addition     | a role or skill needs the project's own steps | yes                                                                                     |
| Setting          | a number, name or switch differs              | in part: keys are declared centrally today; jobs is the first domain to declare its own |
| Env contract     | a child process must be told something        | in use; not yet declared by each domain                                                 |

## Command hook

- **Rule:** Risa runs a command the project names. Exit 0 is fine. Any other exit is a failure (a gate refuses), except the reserved codes, 124 to 127 and 128 and up, which mean it didn't run. It may print `key=value` facts.
- **Declared by:** the domain that runs it.
- **Today:** `hooks.*` and `commands.*` are still two shapes. `hooks.quarantineCheck` and `hooks.docBudget` read 1 as refused and any other non-zero exit as didn't run; other hooks read any non-zero exit as a failure.
- **Not built:** the one shape, dropping the keys nothing reads, and moving the projects' configs in step (RISA-4775).

## Declared process

- **Rule:** the project says what a service is (command, health, needs, preflight, env templates); the machine says where it runs. Health, needs and preflight follow the command hook's rule. The restart policy is settings.
- **Declared by:** jobs, which runs services.
- **Today:** `services.<name>` in `risa.json` and `~/.risa/services.json` (`risa doc services`).

## Data file

- **Rule:** one domain owns each file's format: a versioned schema, checked on read, refused clearly. Project code reads it only through that domain's public door module; the rest of Risa is private to projects.
- **Declared by:** the domain that owns the format.
- **Today:** `paths.tierData`, read through `ci/tier-data.mjs`, which checks its shape. Its format has no version yet.

## Doc addition

- **Rule:** the project's text follows Risa's own for a role or a skill, or joins the section whose heading it repeats. It never replaces Risa's text.
- **Declared by:** the role's or skill's owner.
- **Today:** `roles.check.additions` in `risa.json` names `docs/check.md`. `roles.<role>.replacement` is still accepted, is unused, and is to be dropped.

## Setting

- **Rule:** a domain declares each key's name, type and default beside its code, and whether a machine may set it; the central config only collects them. The project's value wins over the machine's, and the machine's over the default. An unknown key is refused with the nearest known name; in another project's config, only read here (`peer`), it is passed over.
- **Declared by:** the domain that reads it.
- **Today:** jobs declares its own in `loops/jobs/settings.json`, which `loops/config/settings.ts` collects and `loops/config/setting.ts` reads. Every other key is still in `SHAPE` in `loops/config/config.ts`, an unknown one refused without a suggestion.

## Env contract

- **Rule:** what Risa hands a child process, and what a project or CI sets for Risa, is part of the domain's public door and changes only in step with the projects. A tuning knob is a setting, not an env name. Test and state-folder overrides stay private.
- **Declared by:** the domain that starts the child or reads the name.
- **Today:** jobs gives a follow-up `RISA_JOB_ID`, `RISA_JOB_EXIT` and `RISA_JOB_LOG`, and the command that hears of a lost job the names in its page (`loops/jobs/PAGE.md`).
