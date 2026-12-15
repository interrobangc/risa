// The inbox lines an ingest would still file (agent-roles-tender): the count behind the
// tender's `ingest` step. A project with an inbox store (the `inbox` group) keeps its new
// lines there; `backlog ingest` files each once, writing its line key (inbox-format.ts lineKey)
// into the filed item's note, and drops the line from the store only once origin has the
// item. Until then the store still holds a filed line: the count leaves out every line
// whose key is among the inbox keys of the backlog and its archive (backlog-home.ts), as
// the backlog command's doctor (storeFindings) tells them.
//
// format.ts loads the process's project config at import and exits when it can't, so
// it and the store modules are imported inside the function: inboxPending never throws
// or exits, and answers 0 for a project with no inbox store, a store that can't be read
// or, fetching, can't be reached. The item ids it parses are the process's config's (the
// project's own, as `risa tend` runs in it).

/** The failure messages already printed in this process. */
const said = new Set<string>();

/**
 * The number of lines in the project's inbox store that an ingest would still file; 0
 * with no store, or when the store or the project's config can't be read.
 * @param main the project's main checkout
 * @param opts `fetch: true` fetches the store first (best effort: offline reads the last
 *   fetched copy); `false` reads the clone's last fetched copy with no network
 */
export async function inboxPending(
  main: string,
  { fetch = false }: { fetch?: boolean } = {},
): Promise<number> {
  try {
    const { inboxStore, loadConfig } = await import("../config/config.ts");
    const { configFor } = await import("../config/machine.ts");
    const { config } = loadConfig({ path: configFor({ top: main, main }) });
    const store = inboxStore(config);
    if (!store) return 0;
    // format.ts's own load would exit on a broken process config: try it first.
    loadConfig();
    const { storeFor } = await import("../../backlog/inbox-store-write.ts");
    const text = storeFor(store.repo).read(store.file, { fetch });
    if (text === null) return 0;
    const fmt = await import("../../backlog/format.ts");
    const inboxFmt = await import("../../backlog/inbox-format.ts");
    const entries = inboxFmt.newInboxEntries(text);
    if (!entries.length) return 0;
    const { archiveText, backlogText } = await import("../../backlog/backlog-home.ts");
    const items = [backlogText(config, main, { fetch }), archiveText(config, main, { fetch })].flatMap((t) =>
      t === null ? [] : fmt.parse(t, { lenient: true }).items,
    );
    const keys = inboxFmt.inboxKeys(items);
    return entries.filter((e) => !keys.has(inboxFmt.lineKey(e))).length;
  } catch (e) {
    // A file that isn't there (a missing config is a ConfigError with code ENOENT) is
    // normal; any other failure prints once per distinct message in this process, never on
    // every poll (RISA-3657).
    const message = e instanceof Error ? e.message : String(e);
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT" && !said.has(message)) {
      said.add(message);
      console.error(`tend-inbox: can't count the inbox lines: ${message}`);
    }
    return 0;
  }
}
