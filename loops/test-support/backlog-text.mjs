// A backlog's text for a test outside backlog/ that builds or reads a fixture's file: the parsers on
// the config the tests run on. No code but a test's imports them past the door (backlog/PAGE.md).
import { loadConfig } from "../config/config.ts";
import { formOf } from "../../backlog/form.ts";
import * as hub from "../../backlog/backlog-rows.ts";
import * as items from "../../backlog/items.ts";
import * as topics from "../../backlog/topics.ts";

const FORM = formOf(loadConfig().config);

export const { LANDER_STANDING, renderTable, stateOf } = topics;
/** The id form. */
export const IDS = FORM.ids;
/** The topic table's heading. */
export const SECTION = FORM.heading;

/** @param {string} text @param {{ lenient?: boolean }} [opts] */
export const parse = (text, opts) => items.parse(FORM, text, opts);
/** @param {items.Backlog} b */
export const render = (b) => items.render(FORM, b);
/** @param {items.Backlog} b @param {Parameters<typeof items.add>[2]} a */
export const add = (b, a) => items.add(FORM, b, a);
/** @param {items.Backlog} b @param {string} id */
export const find = (b, id) => items.find(FORM, b, id);
/** @param {items.Item} it @param {string} key @param {string} value */
export const setField = (it, key, value) => items.setField(FORM, it, key, value);
/** @param {string} preamble */
export const rowsOf = (preamble) => topics.rowsOf(FORM, preamble);
/** @param {string} preamble @param {topics.Row[]} rows @param {{ intro?: string }} [opts] */
export const withRows = (preamble, rows, opts) => topics.withRows(FORM, preamble, rows, opts);
/**
 * @param {topics.Row[]} rows @param {string} topic @param {string[]} pairs
 * @param {topics.Position} [pos] @param {{ today?: string, archived?: string[] }} [opts]
 */
export const addRow = (rows, topic, pairs, pos, opts) => topics.addRow(FORM, rows, topic, pairs, pos, opts);
/** @param {topics.Row} row @param {string[]} pairs @param {{ today?: string }} [opts] */
export const setRow = (row, pairs, opts) => topics.setRow(FORM, row, pairs, opts);
/** The hub's rows of a backlog's texts. @param {hub.Texts} texts */
export const toRows = (texts) => hub.toRows(FORM, texts);
