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

export const parse = (text: string, opts?: { lenient?: boolean }) => items.parse(FORM, text, opts);
export const render = (b: items.Backlog) => items.render(FORM, b);
export const add = (b: items.Backlog, a: Parameters<typeof items.add>[2]) => items.add(FORM, b, a);
export const find = (b: items.Backlog, id: string) => items.find(FORM, b, id);
export const setField = (it: items.Item, key: string, value: string) => items.setField(FORM, it, key, value);
export const rowsOf = (preamble: string) => topics.rowsOf(FORM, preamble);
export const withRows = (preamble: string, rows: topics.Row[], opts?: { intro?: string }) =>
  topics.withRows(FORM, preamble, rows, opts);
export const addRow = (
  rows: topics.Row[],
  topic: string,
  pairs: string[],
  pos?: topics.Position,
  opts?: { today?: string; archived?: string[] },
) => topics.addRow(FORM, rows, topic, pairs, pos, opts);
export const setRow = (row: topics.Row, pairs: string[], opts?: { today?: string }) =>
  topics.setRow(FORM, row, pairs, opts);
/** The hub's rows of a backlog's texts. */
export const toRows = (texts: hub.Texts) => hub.toRows(FORM, texts);
