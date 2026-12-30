// The asks operations over a list in this process, for a test of what reads and changes asks on the hub: the
// operations themselves are hub-asks.test.mjs's. A project in `down` can't be read.
type Row = { ask: any; rev: number; machine: string; archived: boolean };

export function fakeAsksHub() {
  const rows: Record<string, Row[]> = {};
  const down = new Set<string>();
  const of = (project: string) => (rows[project] ??= []);
  return {
    down,
    /** Files a question of PROJECT, over FIELDS; its id. */
    file(project: string, fields: Record<string, unknown> = {}): string {
      const id = `a${of(project).length + 1}`;
      const ask = {
        ...{ id, kind: "question", topic: "demo", session: "prd-demo", text: "Land now?" },
        ...{
          options: ["yes", "wait"],
          recommended: null,
          defaults: false,
          askedAt: new Date().toISOString(),
        },
        ...{ answer: null, answeredAt: null, defaulted: false, doneAt: null },
        ...fields,
      };
      of(project).push({ ask, rev: 1, machine: "galley", archived: false });
      return id;
    },
    ask: (project: string, id: string) => of(project).find((r) => r.ask.id === id)?.ask,
    call(op: string, a: any): any {
      if (down.has(a.project)) throw new Error("the hub doesn't answer");
      if (op === "asks.list") return of(a.project).filter((r) => a.archived || !r.archived);
      const row = of(a.project).find((r) => r.ask.id === a.id);
      if (op === "asks.get") return row ?? null;
      if (op !== "asks.update") throw new Error(`${op} isn't one of this hub's`);
      if (!row || row.rev !== a.rev) return { ok: false };
      Object.assign(row, { ask: a.ask, rev: row.rev + 1 });
      return { ok: true, rev: row.rev };
    },
  };
}
