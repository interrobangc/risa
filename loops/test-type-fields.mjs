// The declared fields of a declaration file in `types/` (RISA-1912), for the drift tests that
// compare a type with what Risa really produces (a view's columns, a command's JSON). It reads
// the file as text, not through the compiler (typescript 7's only JS export is unstable), so
// the files keep one plain style, stated in each file's header:
//
//   - each type is an exported interface (`export interface Name {`, no `extends`) or object
//     type alias (`export type Name = {`), closed by `}` (or `};`) alone on its line;
//   - one field per line, `name: Type;` or `name?: Type;` (a method `name(…): Type;` counts
//     as a field), a trailing `//` comment allowed;
//   - a nested object type is written inline, its field line ending in `{` (`name?: {`), its
//     own fields one per line, closed by `}` with any `[]` or `| null` and the `;`;
//   - outside a type: blank lines, comments, `import` lines, and one-line `export type`
//     aliases (not object types), `export function` and `export const` declarations.
//
// Any other line throws, naming the file and line.
//
//   - declaredFields(file): { [type]: { [field]: { optional, fields } } }, `fields` the nested
//     object type's own (the same shape), or null.
//   - fieldDrift(name, fields, value): the lines where VALUE (an object a builder made) and
//     the declared FIELDS disagree, one per field: a key not declared, a required field
//     missing; then the same one level down for each nested field VALUE has (each element
//     of an array), named `<name>.<field>`. [] when they agree.
import { readFileSync } from "node:fs";

/** @typedef {{ optional: boolean, fields: Fields | null }} Field */
/** @typedef {{ [name: string]: Field }} Fields */

const IDENT = String.raw`[A-Za-z_$][\w$]*`;
const OPEN_TYPE = new RegExp(String.raw`^export\s+(?:interface\s+(${IDENT})|type\s+(${IDENT})\s*=)\s*\{$`);
const CLOSE_TYPE = /^\};?$/;
const FIELD = new RegExp(String.raw`^(?:readonly\s+)?(${IDENT})(\?)?\s*(?:\([^()]*\))?\s*:\s*[^;\s][^;]*;$`);
const OPEN_NESTED = new RegExp(String.raw`^(?:readonly\s+)?(${IDENT})(\?)?\s*:\s*\{$`);
const CLOSE_NESTED = /^\}(?:\[\])*(?:\s*\|\s*null)?;$/;
const OUTSIDE = [
  /^import\s.+;$/,
  /^export\s+(?:declare\s+)?(?:function|const)\s.+;$/,
  new RegExp(String.raw`^export\s+type\s+${IDENT}(?:<[^>]*>)?\s*=\s*[^{\s].*;$`),
];

/**
 * The exported object types FILE declares, by name, each with its fields.
 * @param {string} file
 * @returns {{ [type: string]: Fields }}
 */
export function declaredFields(file) {
  const lines = readFileSync(file, "utf8").split("\n");
  /** @type {{ [type: string]: Fields }} */
  const types = {};
  /** The open type's fields, then each open nested type's: innermost last. @type {Fields[]} */
  const open = [];
  let comment = false;
  const fail = (/** @type {number} */ i, /** @type {string} */ why) => {
    throw new Error(`${file}:${i + 1}: ${why}: ${lines[i]?.trim() ?? ""}`);
  };
  const add = (/** @type {number} */ i, /** @type {string} */ name, /** @type {Field} */ field) => {
    const into = open[open.length - 1];
    if (Object.hasOwn(into, name)) fail(i, `field ${name} declared twice`);
    into[name] = field;
  };
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (comment) {
      if (line.includes("*/")) comment = false;
      continue;
    }
    if (line.startsWith("/*")) {
      comment = !line.includes("*/", 2);
      continue;
    }
    if (line === "" || line.startsWith("//")) continue;
    line = line.replace(/([;{])\s*\/\/.*$/, "$1");
    if (!open.length) {
      const m = line.match(OPEN_TYPE);
      if (m) {
        const name = m[1] ?? m[2];
        if (Object.hasOwn(types, name)) fail(i, `type ${name} declared twice`);
        open.push((types[name] = {}));
      } else if (!OUTSIDE.some((re) => re.test(line))) fail(i, "unreadable line");
      continue;
    }
    const nested = line.match(OPEN_NESTED);
    const field = nested ? null : line.match(FIELD);
    if (nested) {
      /** @type {Fields} */
      const fields = {};
      add(i, nested[1], { optional: nested[2] === "?", fields });
      open.push(fields);
    } else if (field) add(i, field[1], { optional: field[2] === "?", fields: null });
    else if (open.length > 1 && CLOSE_NESTED.test(line)) open.pop();
    else if (open.length === 1 && CLOSE_TYPE.test(line)) open.pop();
    else fail(i, "unreadable line");
  }
  if (comment || open.length) fail(lines.length - 1, "unclosed at the end of the file");
  return types;
}

/**
 * Where VALUE and the declared FIELDS disagree, one line per field, named after NAME.
 * @param {string} name @param {Fields} fields @param {any} value
 * @returns {string[]}
 */
export function fieldDrift(name, fields, value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return [`${name}: not an object: ${JSON.stringify(value)}`];
  const out = [];
  for (const key of Object.keys(value))
    if (!Object.hasOwn(fields, key)) out.push(`${name}: ${key} is not declared`);
  for (const [key, field] of Object.entries(fields))
    if (!field.optional && !Object.hasOwn(value, key)) out.push(`${name}: ${key} is declared but missing`);
  for (const [key, field] of Object.entries(fields)) {
    const v = value[key];
    if (!field.fields || v == null) continue;
    for (const item of Array.isArray(v) ? v : [v])
      out.push(...fieldDrift(`${name}.${key}`, field.fields, item));
  }
  return out;
}
