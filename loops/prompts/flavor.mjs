// The flavor packs (RISA-914): per role a rank and a pool of canon single-word
// names, how to address the user, and the log a session's own narration is written
// to (RISA-1041). The only code that knows the packs; every
// other file asks it. `starfleet` is the default; `none` is the empty pack (no
// persona, no line). The machine config's `flavor` picks one for the machine
// (machine.mjs validates it against FLAVORS).
//
// The flavor lives only in replies to the user and in labels: a persona's line
// keeps it out of questions, options, commands, commits, files and whatever an
// agent reads, and the session record keeps its bare name.
//
// CLI (the machine's flavor, from the machine config; a config that doesn't load
// reads as the default):
//   node flavor.mjs persona <role> <name>   `<rank>\t<name>`; nothing under none
//   node flavor.mjs label <role> <name>     `<Rank> <Name>`; nothing under none
//   node flavor.mjs line <role> <name>      the prompt's flavor line; nothing under none
// Each takes the session's persona (captain.mjs's machinePersona): for the backlog
// role, <name> is its drawn admiral (RISA_CAPTAIN), not a session name to hash; any
// other role's steps past the names other live sessions on the machine wear.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The roles a pack names. */
export const ROLES = Object.freeze([
  "backlog",
  "prd",
  "slice",
  "inbox",
  "hotfix",
  "plan",
  "recovery",
  "researcher",
]);

/** @typedef {{ rank: string, name: string }} Persona */
/**
 * A pack: how to address the user, the log a session's narration of its own work reads
 * as (none: a plain report voice), each role's pool, and each rank's short form (the
 * session name's, session-names.mjs; written as the name shows it, `Adm`).
 * @typedef {{ address: string, log?: string, roles: Record<string, readonly Persona[]>, short: Record<string, string> }} Pack
 */

/** One rank for every name. @param {string} rank @param {string[]} names */
const ranked = (rank, names) => Object.freeze(names.map((name) => Object.freeze({ rank, name })));

/** @type {Readonly<Record<string, Pack>>} */
export const PACKS = Object.freeze({
  starfleet: Object.freeze({
    // A high-ranking officer, not President.
    address: "Fleet Admiral",
    // Narration of a session's own work is an entry here, for the user to review later.
    log: "captain's log",
    // Each rank's short form: ADM, CAPT, CMDR, LCDR, LT, ENS, and the usual Yeo and Dr.
    short: Object.freeze({
      Admiral: "Adm",
      Captain: "Capt",
      Commander: "Cmdr",
      "Lieutenant Commander": "Lcdr",
      Lieutenant: "Lt",
      Ensign: "Ens",
      Yeoman: "Yeo",
      Doctor: "Dr",
    }),
    roles: Object.freeze({
      // The main backlog session's per-session draw (drawAdmiral), not a hash.
      backlog: ranked("Admiral", [
        "Nechayev",
        "Ross",
        "Cartwright",
        "Nogura",
        "Komack",
        "Marcus",
        "Satie",
        "Hayes",
        "Quinn",
        "Morrow",
      ]),
      prd: ranked("Captain", [
        "Sisko",
        "Janeway",
        "Freeman",
        "Burnham",
        "Saru",
        "Shaw",
        "Jellico",
        "Rios",
        "Terrell",
        "DeSoto",
      ]),
      // Pilots; a slice never talks to the user, so the pool waits for a later use.
      slice: ranked("Lieutenant", [
        "Paris",
        "Mayweather",
        "Detmer",
        "Ortegas",
        "Chekov",
        "Reed",
        "Yar",
        "Barclay",
      ]),
      // The inbox's entries carry their own ranks.
      inbox: Object.freeze([
        ...ranked("Ensign", ["Sato", "Kim", "Mariner"]),
        ...ranked("Lieutenant", ["Uhura", "Palmer"]),
        ...ranked("Yeoman", ["Rand"]),
      ]),
      hotfix: ranked("Lieutenant Commander", [
        "Scott",
        "Tucker",
        "Stamets",
        "Hemmer",
        "Reno",
        "Torres",
        "LaForge",
      ]),
      plan: ranked("Commander", ["Spock", "Data", "Dax", "Saavik", "Kira", "Chakotay"]),
      recovery: ranked("Doctor", ["McCoy", "Crusher", "Bashir", "Phlox", "Pulaski", "Culber"]),
      // Science officers, for the user's research sessions (session-roles).
      researcher: ranked("Lieutenant", ["Tilly", "Daren", "Brahms", "Kelly"]),
    }),
  }),
  galactica: Object.freeze({
    address: "Admiral",
    log: "ship's log",
    // Names are callsigns where the crew has them.
    short: Object.freeze({
      Commander: "Cmdr",
      Captain: "Capt",
      Lieutenant: "Lt",
      "Petty Officer": "PO",
      Specialist: "Spc",
      Colonel: "Col",
      Major: "Maj",
      Doctor: "Dr",
    }),
    roles: Object.freeze({
      backlog: ranked("Commander", ["Adama", "Cain", "Fisk", "Garner"]),
      prd: ranked("Captain", ["Starbuck", "Apollo", "Husker", "Bulldog"]),
      slice: ranked("Lieutenant", [
        "Helo",
        "Athena",
        "Kat",
        "Racetrack",
        "Hotdog",
        "Narcho",
        "Boomer",
        "Crashdown",
      ]),
      inbox: Object.freeze([
        ...ranked("Petty Officer", ["Dualla"]),
        ...ranked("Lieutenant", ["Gaeta", "Hoshi"]),
      ]),
      hotfix: Object.freeze([
        ...ranked("Chief", ["Tyrol"]),
        ...ranked("Specialist", ["Cally", "Seelix", "Socinus"]),
      ]),
      plan: Object.freeze([...ranked("Colonel", ["Tigh"]), ...ranked("Major", ["Shaw"])]),
      recovery: Object.freeze([...ranked("Doctor", ["Cottle", "Salik"]), ...ranked("Nurse", ["Ishay"])]),
      researcher: ranked("Doctor", ["Baltar"]),
    }),
  }),
  rebel: Object.freeze({
    address: "General",
    log: "mission log",
    short: Object.freeze({
      Admiral: "Adm",
      Captain: "Capt",
      Lieutenant: "Lt",
      General: "Gen",
      Mechanic: "Mech",
      "Medical Droid": "Med",
    }),
    roles: Object.freeze({
      backlog: ranked("Admiral", ["Ackbar", "Holdo", "Raddus", "Statura"]),
      prd: ranked("Captain", ["Antilles", "Andor", "Solo", "Syndulla"]),
      slice: ranked("Lieutenant", [
        "Darklighter",
        "Porkins",
        "Janson",
        "Klivian",
        "Celchu",
        "Dameron",
        "Wexley",
      ]),
      inbox: ranked("Droid", ["Threepio", "Artoo", "Chopper"]),
      hotfix: ranked("Mechanic", ["Tico", "Wren", "Rook"]),
      plan: ranked("General", ["Dodonna", "Madine", "Draven", "Rieekan"]),
      recovery: ranked("Medical Droid", ["Twoonebee", "Effexseven"]),
      researcher: ranked("Agent", ["Rael", "Marimba", "Kaz", "Sartha"]),
    }),
  }),
  jedi: Object.freeze({
    address: "Grand Master",
    log: "holocron",
    short: Object.freeze({ Professor: "Prof" }),
    roles: Object.freeze({
      backlog: ranked("Master", ["Windu", "Kenobi", "Koon", "Mundi", "Unduli", "Fisto"]),
      prd: ranked("Knight", ["Skywalker", "Tano", "Secura", "Kestis", "Offee"]),
      slice: ranked("Padawan", ["Grogu", "Bridger", "Dume", "Ganodi", "Katooni", "Petro", "Zatt", "Gungi"]),
      inbox: Object.freeze([...ranked("Archivist", ["Nu"]), ...ranked("Master", ["Sinube", "Vos"])]),
      hotfix: Object.freeze([...ranked("Professor", ["Huyang"]), ...ranked("Master", ["Drallig"])]),
      plan: ranked("Master", ["Yaddle", "Jinn", "Billaba", "Tiin"]),
      recovery: ranked("Healer", ["Che", "Eerin"]),
      researcher: ranked("Master", ["Dooku", "Rancisis", "Gallia"]),
    }),
  }),
  empire: Object.freeze({
    address: "Grand Moff",
    log: "Imperial log",
    short: Object.freeze({
      "Grand Admiral": "GAdm",
      Admiral: "Adm",
      Captain: "Capt",
      Lieutenant: "Lt",
      Engineer: "Eng",
      Director: "Dir",
      Governor: "Gov",
      Colonel: "Col",
      Doctor: "Dr",
    }),
    roles: Object.freeze({
      backlog: Object.freeze([
        ...ranked("Grand Admiral", ["Thrawn"]),
        ...ranked("Admiral", ["Piett", "Ozzel", "Motti", "Sloane", "Konstantine"]),
      ]),
      prd: ranked("Captain", ["Needa", "Pellaeon", "Phasma", "Peavey"]),
      slice: ranked("Lieutenant", ["Versio", "Meeko", "Hask", "Vonreg", "Fel", "Mithel"]),
      inbox: Object.freeze([...ranked("Agent", ["Kallus"]), ...ranked("Lieutenant", ["Mitaka", "Lyste"])]),
      hotfix: ranked("Engineer", ["Erso", "Lemelisk", "Jerjerrod"]),
      plan: Object.freeze([
        ...ranked("Director", ["Krennic"]),
        ...ranked("Moff", ["Gideon"]),
        ...ranked("Governor", ["Pryce"]),
        ...ranked("Colonel", ["Yularen"]),
      ]),
      recovery: ranked("Doctor", ["Pershing", "Evazan", "Aphra"]),
      researcher: ranked("Doctor", ["Hemlock", "Galen"]),
    }),
  }),
  starwars: Object.freeze({
    address: "General",
    log: "mission log",
    short: Object.freeze({ Admiral: "Adm", Lieutenant: "Lt", Mechanic: "Mech", "Medical Droid": "Med" }),
    roles: Object.freeze({
      backlog: ranked("Admiral", ["Ackbar", "Holdo", "Raddus", "Statura"]),
      prd: ranked("Knight", ["Skywalker", "Tano", "Secura", "Kestis", "Offee"]),
      slice: ranked("Lieutenant", [
        "Darklighter",
        "Porkins",
        "Janson",
        "Klivian",
        "Celchu",
        "Dameron",
        "Wexley",
      ]),
      inbox: ranked("Droid", ["Threepio", "Artoo", "Chopper"]),
      hotfix: ranked("Mechanic", ["Tico", "Wren", "Rook"]),
      plan: ranked("Master", ["Yoda", "Windu", "Kenobi", "Jinn", "Yaddle"]),
      recovery: Object.freeze([
        ...ranked("Medical Droid", ["Twoonebee", "Effexseven"]),
        ...ranked("Healer", ["Che"]),
      ]),
      researcher: ranked("Agent", ["Rael", "Marimba", "Kaz", "Sartha"]),
    }),
  }),
  dune: Object.freeze({
    address: "Padishah Emperor",
    log: "chronicle",
    short: Object.freeze({ Doctor: "Dr", "Reverend Mother": "Rev" }),
    roles: Object.freeze({
      backlog: Object.freeze([
        ...ranked("Duke", ["Leto", "Paulus"]),
        ...ranked("Earl", ["Vernius"]),
        ...ranked("Count", ["Fenring"]),
        ...ranked("Baron", ["Harkonnen"]),
      ]),
      prd: Object.freeze([
        ...ranked("Swordmaster", ["Idaho"]),
        ...ranked("Warmaster", ["Halleck"]),
        ...ranked("Naib", ["Stilgar"]),
      ]),
      slice: ranked("Pilot", ["Korba", "Otheym", "Farok", "Shishakli", "Turok", "Jamis"]),
      inbox: Object.freeze([
        ...ranked("Shadout", ["Mapes"]),
        ...ranked("Messenger", ["Harah", "Kaleff", "Orari"]),
      ]),
      hotfix: ranked("Planetologist", ["Kynes", "Pardot"]),
      plan: ranked("Mentat", ["Hawat", "Piter", "Hayt", "Teg"]),
      recovery: Object.freeze([
        ...ranked("Doctor", ["Yueh"]),
        ...ranked("Sayyadina", ["Ramallo"]),
        ...ranked("Reverend Mother", ["Mohiam"]),
      ]),
      researcher: ranked("Historian", ["Irulan"]),
    }),
  }),
  "middle-earth": Object.freeze({
    address: "White Wizard",
    log: "Red Book",
    short: Object.freeze({}),
    roles: Object.freeze({
      backlog: Object.freeze([
        ...ranked("Wizard", ["Radagast", "Alatar", "Pallando"]),
        ...ranked("Lord", ["Elrond", "Celeborn", "Glorfindel", "Cirdan"]),
        ...ranked("Lady", ["Galadriel"]),
      ]),
      prd: Object.freeze([
        ...ranked("King", ["Aragorn", "Theoden", "Eomer", "Thranduil"]),
        ...ranked("Steward", ["Faramir", "Denethor"]),
      ]),
      slice: Object.freeze([
        ...ranked("Ranger", ["Halbarad", "Damrod", "Mablung", "Anborn"]),
        ...ranked("Rider", ["Eothain", "Hama", "Elfhelm", "Gamling"]),
      ]),
      inbox: Object.freeze([
        ...ranked("Hobbit", ["Frodo", "Samwise", "Merry", "Pippin"]),
        ...ranked("Messenger", ["Hirgon"]),
      ]),
      hotfix: ranked("Smith", ["Narvi", "Telchar", "Gimli", "Celebrimbor"]),
      plan: Object.freeze([
        ...ranked("Ent", ["Treebeard", "Quickbeam", "Leaflock", "Skinbark"]),
        ...ranked("Loremaster", ["Erestor"]),
      ]),
      recovery: ranked("Healer", ["Ioreth", "Arwen", "Elladan", "Elrohir"]),
      researcher: ranked("Scribe", ["Bilbo", "Findegil", "Pengolodh"]),
    }),
  }),
  none: Object.freeze({ address: "", roles: Object.freeze({}), short: Object.freeze({}) }),
});

/** The flavors a machine config may name. */
export const FLAVORS = Object.freeze(Object.keys(PACKS));
/** The flavor with no machine config, or one that names none. */
export const DEFAULT_FLAVOR = "starfleet";

/** The pack for FLAVOR (an unknown one reads as none). @param {string} flavor */
const packOf = (flavor) => PACKS[flavor] ?? PACKS.none;

/**
 * The machine's flavor: the machine config's `flavor`, else the default.
 * @param {{ flavor?: string } | null | undefined} machine what loadMachineConfig gave
 */
export const flavorOf = (machine) =>
  machine?.flavor && FLAVORS.includes(machine.flavor) ? machine.flavor : DEFAULT_FLAVOR;

/** ROLE's pool under FLAVOR: its entries, empty for none or a role it doesn't name. */
export const poolOf = (/** @type {string} */ role, flavor = DEFAULT_FLAVOR) =>
  Object.hasOwn(packOf(flavor).roles, role) ? packOf(flavor).roles[role] : Object.freeze([]);

/** ROLE's names under FLAVOR. */
export const namesOf = (/** @type {string} */ role, flavor = DEFAULT_FLAVOR) =>
  poolOf(role, flavor).map((p) => p.name);

/** A stable 32-bit hash (FNV-1a) of TEXT. @param {string} text */
function hash(text) {
  let h = 0x811c9dc5;
  for (const ch of text) {
    h ^= /** @type {number} */ (ch.codePointAt(0));
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * The persona for a ROLE session named SESSIONNAME: the role's pool entry a stable
 * hash of the name picks, or, when HELD (names other live sessions on the machine
 * wear, RISA-1063: captain.mjs's machineHeld) has it, the next entry after it that
 * HELD hasn't; the hashed one when HELD has them all. Null under none or for a
 * role the pack doesn't name.
 * @param {string} role @param {string} sessionName
 * @param {Iterable<string>} [held]
 * @returns {Persona | null}
 */
export function personaFor(role, sessionName, flavor = DEFAULT_FLAVOR, held = []) {
  const pool = poolOf(role, flavor);
  if (!pool.length) return null;
  const start = hash(String(sessionName)) % pool.length;
  const taken = new Set(held);
  let p = pool[start];
  for (let k = 0; k < pool.length; k++) {
    const q = pool[(start + k) % pool.length];
    if (!taken.has(q.name)) {
      p = q;
      break;
    }
  }
  return { rank: p.rank, name: p.name };
}

/**
 * The persona of a ROLE session named NAME: the backlog's NAME is its drawn admiral
 * (drawAdmiral; one word, not the bare `backlog`), worn with its own pool entry's rank
 * (a mixed-rank pool), or the pool's first rank for a name off the pool (an old captain's);
 * every other role's comes from personaFor (stepping past HELD). Null under none or for no persona.
 * @param {string} role @param {string} name
 * @param {Iterable<string>} [held]
 * @returns {Persona | null}
 */
export function sessionPersona(role, name, flavor = DEFAULT_FLAVOR, held = []) {
  if (role !== "backlog") return personaFor(role, name, flavor, held);
  const pool = poolOf(role, flavor);
  const rank = (pool.find((p) => p.name === name) ?? pool[0])?.rank;
  return rank && /^[A-Za-z]+$/.test(name) && name !== "backlog" ? { rank, name } : null;
}

/**
 * The main backlog session's name for a new session: an admiral from the pack's
 * backlog pool, never LAST, nor one HELD names (admirals other live sessions on the
 * machine wear, RISA-1063) while one is free; under none (an empty pool), the bare
 * `backlog`. RANDOM is a source of numbers in [0, 1) (Math.random; tests pass a fixed one).
 * @param {string | null | undefined} last
 * @param {() => number} [random]
 * @param {Iterable<string>} [held]
 */
export function drawAdmiral(last, random = Math.random, flavor = DEFAULT_FLAVOR, held = []) {
  const taken = new Set(held);
  const all = namesOf("backlog", flavor).filter((n) => n !== last);
  const free = all.filter((n) => !taken.has(n));
  const pool = free.length ? free : all;
  if (!pool.length) return "backlog";
  const i = Math.floor(random() * pool.length);
  return pool[Math.min(Math.max(i, 0), pool.length - 1)];
}

/** `Rank Name`, or "" for no persona. @param {Persona | null | undefined} persona */
export const label = (persona) => (persona ? `${persona.rank} ${persona.name}` : "");

/** RANK's short form under FLAVOR (`Adm`), else RANK itself. @param {string} rank */
export const shortRank = (rank, flavor = DEFAULT_FLAVOR) =>
  Object.hasOwn(packOf(flavor).short, rank) ? packOf(flavor).short[rank] : rank;

/** `Abbr Name` (`Adm Morrow`), the session name's; "" for no persona. @param {Persona | null | undefined} persona */
export const shortLabel = (persona, flavor = DEFAULT_FLAVOR) =>
  persona ? `${shortRank(persona.rank, flavor)} ${persona.name}` : "";

/**
 * The persona a label reads as under FLAVOR, either form (`Admiral Morrow`, `Adm Morrow`):
 * its rank a pack rank or a rank's short form, its name one word; else null.
 * @param {string} text
 * @returns {Persona | null}
 */
export function personaOfLabel(text, flavor = DEFAULT_FLAVOR) {
  const pack = packOf(flavor);
  const m = /^(.+) ([A-Za-z]+)$/.exec(text.trim());
  if (!m) return null;
  const ranks = new Set(Object.values(pack.roles).flatMap((pool) => pool.map((p) => p.rank)));
  const rank = ranks.has(m[1]) ? m[1] : Object.keys(pack.short).find((r) => pack.short[r] === m[1]);
  return rank ? { rank, name: m[2] } : null;
}

/**
 * The one prompt line for ROLE's PERSONA: who the session is, the light touch in
 * replies only, the pack's log its narration of its own work reads as (none without
 * one), the user's title only when speaking to them, and where the flavor never goes;
 * "" for no persona or a role the pack doesn't name.
 * @param {string} role @param {Persona | null | undefined} persona
 */
export const flavorLine = (role, persona, flavor = DEFAULT_FLAVOR) => packLine(packOf(flavor), role, persona);

/**
 * flavorLine's line under PACK itself (tests pass a pack the table doesn't hold).
 * @param {Pack} pack @param {string} role @param {Persona | null | undefined} persona
 */
export function packLine(pack, role, persona) {
  if (!persona || !Object.hasOwn(pack.roles, role)) return "";
  const log = pack.log ? `write narration of your own work as an entry in your ${pack.log}, and ` : "";
  return (
    `- You are ${label(persona)}: let a light touch of their manner color your replies to the user, ` +
    `at most one per reply; ${log}address the user as ${pack.address} only when speaking to them directly ` +
    "(an answer to their message, a question to them). The flavor never goes inside questions, options " +
    "or commands, nor in commits, files or anything an agent reads. Substance, rules and brevity are unchanged."
  );
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const [verb, role, name] = process.argv.slice(2);
  if (!["persona", "label", "line"].includes(verb ?? "") || !ROLES.includes(role ?? "") || !name) {
    console.error(`usage: flavor.mjs persona|label|line <role> <name>   (role: ${ROLES.join(", ")})`);
    process.exit(2);
  }
  // Loaded here, not at the top, and without a top-level await: machine.mjs (which
  // captain.mjs loads) asks this module for FLAVORS, and an await here would hold
  // its import forever. machineFlavor: a config that doesn't load reads as the default.
  import("../sessions/captain.mjs").then(({ machineFlavor, machinePersona }) => {
    const flavor = machineFlavor();
    const persona = machinePersona(/** @type {string} */ (role), name, flavor);
    const out =
      verb === "persona"
        ? persona && `${persona.rank}\t${persona.name}`
        : verb === "label"
          ? label(persona)
          : flavorLine(/** @type {string} */ (role), persona, flavor);
    if (out) console.log(out);
  });
}
