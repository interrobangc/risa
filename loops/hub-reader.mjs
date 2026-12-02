// The hub's reader (hub-readonly): the role `fleet_read`, which reads the schema of the same
// name (db/migrations, "read-views") and nothing else, for a reader such as risa-console.
//
// readerStatements gives the ordered SQL that makes the role and its grants, every
// statement safe to run again; `risa db reader` runs it on the hub's machine as the
// server's owner, through psql on the local socket, with the password on standard input
// (never an argument). No migration makes the role: the hub's own role can't create one.
// readerState and schemaOwner read what any role can see.
//
// The role's settings: login, at most 8 connections, read-only transactions by default and
// a 5 s statement limit. Its grants: usage on the schema, select on every view in it, and
// default privileges, for the schema's owner in that schema, so a view a later migration
// adds there reads at once.

/** The role's name and the schema's: one name for both. */
export const READER = "fleet_read";
/** At most this many of the reader's connections at once. */
export const READER_CONNECTIONS = 8;
/** The reader's statement limit. */
export const READER_TIMEOUT = "5s";

/** NAME quoted as an SQL identifier. @param {string} name */
export const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

/**
 * TEXT as an SQL string literal, whatever standard_conforming_strings is: quotes doubled,
 * and with a backslash in it an E'' literal with each backslash doubled (as libpq's
 * PQescapeLiteral does).
 * @param {string} text
 */
export const literal = (text) => {
  const s = String(text).replace(/'/g, "''");
  return s.includes("\\") ? `E'${s.replace(/\\/g, "\\\\")}'` : `'${s}'`;
};

/**
 * The ordered statements (no trailing semicolons) that make the reader role and its grants.
 * Pure. Every one can be run again: the role is created only when EXISTS is false, and the
 * password is set only when one is given, so a rerun with none leaves it as it was.
 * @param {{ owner: string, password?: string | null, exists?: boolean }} opts
 *   OWNER: the schema's owner (schemaOwner), whose later views the defaults cover.
 * @returns {string[]}
 */
export function readerStatements({ owner, password = null, exists = false }) {
  if (!owner) throw new Error("readerStatements: no schema owner");
  const role = ident(READER);
  const schema = ident(READER);
  return [
    ...(exists ? [] : [`create role ${role} login`]),
    ...(password == null ? [] : [`alter role ${role} password ${literal(password)}`]),
    `alter role ${role} login connection limit ${READER_CONNECTIONS}`,
    `alter role ${role} set default_transaction_read_only = on`,
    `alter role ${role} set statement_timeout = ${literal(READER_TIMEOUT)}`,
    `grant usage on schema ${schema} to ${role}`,
    `grant select on all tables in schema ${schema} to ${role}`,
    `alter default privileges for role ${ident(owner)} in schema ${schema} grant select on tables to ${role}`,
  ];
}

/**
 * What any role can see of the reader: is the schema there, is the role there, and can
 * the role use the schema (false unless both are there).
 * @param {{ query: (text: string, params?: unknown[]) => Promise<any[]> }} db
 * @returns {Promise<{ schema: boolean, role: boolean, usable: boolean }>}
 */
export async function readerState(db) {
  const [r] = await db.query(
    `select exists (select 1 from pg_namespace where nspname = $1::name) as schema,
            exists (select 1 from pg_roles where rolname = $1::name) as role`,
    [READER],
  );
  const schema = Boolean(r.schema);
  const role = Boolean(r.role);
  if (!schema || !role) return { schema, role, usable: false };
  const [u] = await db.query("select has_schema_privilege($1::name, $2::text, 'USAGE') as usable", [
    READER,
    READER,
  ]);
  return { schema, role, usable: Boolean(u.usable) };
}

/**
 * The name of the schema's owner, or null with no schema.
 * @param {{ query: (text: string, params?: unknown[]) => Promise<any[]> }} db
 * @returns {Promise<string | null>}
 */
export async function schemaOwner(db) {
  const [r] = await db.query(
    "select pg_get_userbyid(nspowner) as owner from pg_namespace where nspname = $1",
    [READER],
  );
  return r?.owner ?? null;
}
