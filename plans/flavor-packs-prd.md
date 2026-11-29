# PRD: Flavor packs, seven more crews

Backlog items RISA-1044 (Battlestar Galactica), RISA-1045 (Star Wars: rebel, jedi, empire and a mixed pack), RISA-1046 (Dune) and RISA-1047 (Lord of the Rings). Very low priority, the user's word (2026-11-28). Builds on the flavor packs of `risa-next` (RISA-914), with rank short forms (RISA-1039) and a log name (RISA-1041) already in.

## Decisions

| Decision                                                                                                                                                                                              | Why                                                                                                                                                                                                                                                                 | Source                                                  | Cost to change later                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- |
| Seven new packs, named `galactica`, `rebel`, `jedi`, `empire`, `starwars` (the mixed one), `dune` and `middle-earth`: new values of the machine config's `flavor`; `starfleet` stays the default      | the items' packs; short lowercase names like `starfleet`                                                                                                                                                                                                            | assumed                                                 | medium: a machine config that names one would need editing |
| Dune addresses the user as `Padishah Emperor`, Lord of the Rings as `White Wizard`                                                                                                                    | one rank above the backlog sessions, as starfleet's Fleet Admiral is above its Admirals                                                                                                                                                                             | asked (a93): as recommended, defaulted after 30 minutes | low: one string each                                       |
| The name pools in _The packs_, picked from canon by the planner; Galactica's and Star Wars' follow the items' own names                                                                               | the user: "the planner settles each pool's names" (RISA-1045); the items name the ranks. RISA-1046 and RISA-1047 asked for the user's word on names too: the names are assumed against those notes, to veto here (the plan skeptic: names are wording, never asked) | assumed                                                 | low: data in one module                                    |
| A backlog pool may mix ranks (Lord of the Rings' Wizards and Elf-lords, Dune's Dukes and House heads, the Empire's Grand Admiral): the drawn admiral wears its own entry's rank, not the pool's first | the items ask for mixed backlog ranks; today every backlog persona takes the pool's first rank                                                                                                                                                                      | assumed                                                 | low: one function                                          |
| The main backlog session's last name is recognised under every pack, not only starfleet's, so a new session never redraws the last one and other sessions step past it                                | today only starfleet's admirals and the old captains count, so under another pack the never-the-last rule and the held names quietly fail                                                                                                                           | assumed                                                 | low: one function                                          |
| Each pack names every role (backlog, prd, slice, inbox, hotfix, plan, recovery), where an item leaves a role out the planner fills it from the same canon                                             | a role with no pool has no persona, so its sessions would read bare beside a flavoured crew                                                                                                                                                                         | assumed                                                 | low                                                        |
| Each pack has a log for the session's own narration (`ship's log`, `mission log`, `holocron`, `Imperial log`, `chronicle`, `Red Book`)                                                                | starfleet has its captain's log; a pack without one falls back to the plain report voice                                                                                                                                                                            | assumed                                                 | low                                                        |
| Pack data stays in the one flavor module, not a file per pack                                                                                                                                         | the module is the only code that knows the packs; the data is small                                                                                                                                                                                                 | assumed                                                 | low                                                        |

## Problem

The flavor setting has one crew, starfleet. The user wants to pick another universe for the machine's sessions: Battlestar Galactica, Star Wars (three sides and a mix), Dune and Lord of the Rings. Two things also stop any second pack working well today: the backlog session's drawn name only counts as "its name" when it is a starfleet admiral, and a backlog pool can carry only one rank.

## Solution

Each pack is one entry in the flavor table: how to address the user, a log, a rank and a pool of canon single-word names per role, and short forms for multi-word ranks. The user sets `"flavor": "<pack>"` in `~/.risa/machine.json`; every new session on the machine then wears that crew in its replies and labels, exactly as starfleet's does today. A test holds every pack to the same rules, so a pack that breaks a label or a session name fails the check.

## User stories

1. As the user, I want a Battlestar Galactica pack, so that the backlog sessions are Commanders, the orchestrators Captains by callsign, and the crew answers to me as Admiral (RISA-1044).
2. As the user, I want rebel, jedi and empire packs, so that I can run the machine as a Rebel General, a Jedi Grand Master or a Grand Moff (RISA-1045).
3. As the user, I want a mixed Star Wars pack, so that each role comes from the side that fits it best: Jedi planners, Rebel pilots, a droid inbox (RISA-1045).
4. As the user, I want a Dune pack, so that my sessions read as a Great House (RISA-1046).
5. As the user, I want a Lord of the Rings pack, so that my sessions read as the White Council and its allies (RISA-1047).
6. As the user, I want a pack's backlog sessions to wear their own rank (a Lord, a Wizard, a Grand Admiral), so that a mixed-rank pool reads true (RISA-1046, RISA-1047, RISA-1045).
7. As the user, I want a fresh backlog session under any pack never to take the last one's name, nor one another live session wears, so that the names stay apart as they do under starfleet.
8. As a maintainer, I want every pack held to the same rules by one test, so that a new pack can't break session names or labels.

## Implementation decisions

### The packs

Each line is a role's pool: `Rank Name, Name; Rank Name`. Names are single words of ASCII letters, distinct across a pack's roles. A multi-word rank has a short form, given after the pack; a one-word rank is its own short form.

**`galactica`** (RISA-1044): address `Admiral`; log `ship's log`. Names are callsigns where the crew has them.

- backlog: Commander Adama, Cain, Fisk, Garner
- prd: Captain Starbuck, Apollo, Husker, Bulldog
- slice: Lieutenant Helo, Athena, Kat, Racetrack, Hotdog, Narcho, Boomer, Crashdown
- inbox: Petty Officer Dualla; Lieutenant Gaeta, Hoshi
- hotfix: Chief Tyrol; Specialist Cally, Seelix, Socinus
- plan: Colonel Tigh; Major Shaw
- recovery: Doctor Cottle, Salik; Nurse Ishay
- short: Commander `Cmdr`, Captain `Capt`, Lieutenant `Lt`, Petty Officer `PO`, Specialist `Spc`, Colonel `Col`, Major `Maj`, Doctor `Dr`

**`rebel`** (RISA-1045): address `General`; log `mission log`.

- backlog: Admiral Ackbar, Holdo, Raddus, Statura
- prd: Captain Antilles, Andor, Solo, Syndulla
- slice: Lieutenant Darklighter, Porkins, Janson, Klivian, Celchu, Dameron, Wexley
- inbox: Droid Threepio, Artoo, Chopper
- hotfix: Mechanic Tico, Wren, Rook
- plan: General Dodonna, Madine, Draven, Rieekan
- recovery: Medical Droid Twoonebee, Effexseven
- short: Admiral `Adm`, Captain `Capt`, Lieutenant `Lt`, General `Gen`, Mechanic `Mech`, Medical Droid `Med`

**`jedi`** (RISA-1045): address `Grand Master`; log `holocron`.

- backlog: Master Windu, Kenobi, Koon, Mundi, Unduli, Fisto
- prd: Knight Skywalker, Tano, Secura, Kestis, Offee
- slice: Padawan Grogu, Bridger, Dume, Ganodi, Katooni, Petro, Zatt, Gungi
- inbox: Archivist Nu; Master Sinube, Vos
- hotfix: Professor Huyang; Master Drallig
- plan: Master Yaddle, Jinn, Billaba, Tiin
- recovery: Healer Che, Eerin
- short: Professor `Prof`

**`empire`** (RISA-1045): address `Grand Moff`; log `Imperial log`.

- backlog: Grand Admiral Thrawn; Admiral Piett, Ozzel, Motti, Sloane, Konstantine
- prd: Captain Needa, Pellaeon, Phasma, Peavey
- slice: Lieutenant Versio, Meeko, Hask, Vonreg, Fel, Mithel
- inbox: Agent Kallus; Lieutenant Mitaka, Lyste
- hotfix: Engineer Erso, Lemelisk, Jerjerrod
- plan: Director Krennic; Moff Gideon; Governor Pryce; Colonel Yularen
- recovery: Doctor Pershing, Evazan, Aphra
- short: Grand Admiral `GAdm`, Admiral `Adm`, Captain `Capt`, Lieutenant `Lt`, Engineer `Eng`, Director `Dir`, Governor `Gov`, Colonel `Col`, Doctor `Dr`

**`starwars`**, the mixed pack (RISA-1045): address `General`; log `mission log`. Each role from the side that fits it best.

- backlog: Admiral Ackbar, Holdo, Raddus, Statura (Rebel)
- prd: Knight Skywalker, Tano, Secura, Kestis, Offee (Jedi)
- slice: Lieutenant Darklighter, Porkins, Janson, Klivian, Celchu, Dameron, Wexley (Rebel pilots)
- inbox: Droid Threepio, Artoo, Chopper (droids)
- hotfix: Mechanic Tico, Wren, Rook (Rebel)
- plan: Master Yoda, Windu, Kenobi, Jinn, Yaddle (Jedi)
- recovery: Medical Droid Twoonebee, Effexseven; Healer Che
- short: Admiral `Adm`, Lieutenant `Lt`, Mechanic `Mech`, Medical Droid `Med`

**`dune`** (RISA-1046): address `Padishah Emperor`; log `chronicle`.

- backlog: Duke Leto, Paulus; Earl Vernius; Count Fenring; Baron Harkonnen
- prd: Swordmaster Idaho; Warmaster Halleck; Naib Stilgar
- slice: Pilot Korba, Otheym, Farok, Shishakli, Turok, Jamis
- inbox: Shadout Mapes; Messenger Harah, Kaleff, Orari
- hotfix: Planetologist Kynes, Pardot
- plan: Mentat Hawat, Piter, Hayt, Teg
- recovery: Doctor Yueh; Sayyadina Ramallo; Reverend Mother Mohiam
- short: Doctor `Dr`, Reverend Mother `Rev`

**`middle-earth`** (RISA-1047): address `White Wizard`; log `Red Book`.

- backlog: Wizard Radagast, Alatar, Pallando; Lord Elrond, Celeborn, Glorfindel, Cirdan; Lady Galadriel
- prd: King Aragorn, Theoden, Eomer, Thranduil; Steward Faramir, Denethor
- slice: Ranger Halbarad, Damrod, Mablung, Anborn; Rider Eothain, Hama, Elfhelm, Gamling
- inbox: Hobbit Frodo, Samwise, Merry, Pippin; Messenger Hirgon
- hotfix: Smith Narvi, Telchar, Gimli, Celebrimbor
- plan: Ent Treebeard, Quickbeam, Leaflock, Skinbark; Loremaster Erestor
- recovery: Healer Ioreth, Arwen, Elladan, Elrohir

### The flavor module

- The pack table gains the seven entries; `FLAVORS` follows from it, so the machine config's validation takes the new values with no change of its own.
- `sessionPersona` for the backlog role: when the name is in the pack's backlog pool, the persona wears that entry's rank; a name off the pool (an old captain's) keeps the pool's first rank, as today. Every other role is unchanged.
- No other interface changes: `personaFor`, `drawAdmiral`, `shortRank`, `personaOfLabel` and `flavorLine` already work per pack.

### The captain module

- `isCaptain` (a name the main backlog session has gone by) knows every pack's backlog names as well as the old captains, so `lastCaptain` and `wornBy` read the backlog's name under whichever pack the machine wears, and after a switch between packs.

## Testing decisions

- **One invariants test over every pack but `none`** (the flavor module's test, unit): a non-empty address; every role in `ROLES` with a non-empty pool; names single words of letters, distinct across the pack's roles; ranks title-case words; every rank's short form one word, and the short forms distinct within the pack (so `personaOfLabel` reads every label back); the backlog's drawn persona wears its own entry's rank; `flavorLine` names the address. Starfleet's own tests stay as they are.
- **The captain module's test** (unit): under a non-starfleet pack, `lastCaptain` reads the record's name back and `nextCaptain` never redraws it; `isCaptain` takes a backlog name from any pack and refuses a name from another role.
- Prior art: the existing starfleet tests in the same two files, and their temp-folder records.

## Out of scope

- Any pack beyond the seven, and a pack per project (the flavor stays a machine setting).
- Showing slice pilots' names anywhere (the pools exist, as starfleet's do).
- The machine module's header comment, which lists only `starfleet` and `none`: that module is a running topic's hot file (`usage-aware-drain`); its next edit can say "one of `FLAVORS`".

## Notes

- **Setting a new pack:** an older release refuses a `flavor` it doesn't know, so a machine sets one only once every project on it pins a release with that pack (Caretook pins its own). The default needs no key.
- Names are ASCII (Theoden, Eomer, Cirdan) and letters only (Threepio for C-3PO, Twoonebee for 2-1B, Effexseven for FX-7), because a session name's persona is one word of letters.
