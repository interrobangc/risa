// A `tailscale` program for tests: it keeps what it serves in a JSON file and changes it as the real one does, for the
// words Risa gives it: `ip -4`, `status --json`, `serve status --json`, `serve --bg --https=<port> <target>` and
// `serve --https=<port> [--set-path=/] off`, which with no path takes every path on the port.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stub } from "./autostart-fixture.ts";

export const TAILNET_NAME = "oven.bakery-net.ts.net";

type State = {
  /** What `serve status --json` prints. */
  serve: Record<string, any>;
  /** Whether the tailnet gives HTTPS certificates. */
  certs: boolean;
  /** What a change of what it serves is refused with; "": none is. */
  refuses: string;
  /** Whether `serve status` fails. */
  unread: boolean;
  /** Each change asked of it. */
  changes: string[];
};

const PROGRAM = `
import { readFileSync, writeFileSync } from "node:fs";
const [file, ...args] = process.argv.slice(2);
const state = JSON.parse(readFileSync(file, "utf8"));
const words = args.join(" ");
const say = (o) => console.log(JSON.stringify(o));
if (words === "ip -4") console.log("127.0.0.1");
else if (args[0] === "status")
  say({ Self: { DNSName: "${TAILNET_NAME}." }, CertDomains: state.certs ? ["${TAILNET_NAME}"] : null });
else if (words === "serve status --json") state.unread ? process.exit(1) : say(state.serve);
else {
  state.changes.push(words);
  const port = /--https=(\\d+)/.exec(words)[1];
  const at = "${TAILNET_NAME}:" + port;
  const { TCP = {}, Web = {} } = state.serve;
  if (!state.refuses && words.endsWith(" off")) {
    if (words.includes("--set-path=/")) delete Web[at]?.Handlers["/"];
    else delete Web[at];
    if (!Object.keys(Web[at]?.Handlers ?? {}).length) (delete Web[at], delete TCP[port]);
  } else if (!state.refuses) {
    TCP[port] = { HTTPS: true };
    (Web[at] ??= { Handlers: {} }).Handlers["/"] = { Proxy: args.at(-1) };
  }
  state.serve = { ...state.serve, TCP, Web };
  writeFileSync(file, JSON.stringify(state));
  if (state.refuses) (console.error(state.refuses), process.exit(1));
}
`;

/** The program in DIR, its PATH, and how to read and change what it knows. */
export function tailscaleStub(dir: string, given: Partial<State> = {}) {
  const file = join(dir, "tailscale.json");
  const read = (): State => JSON.parse(readFileSync(file, "utf8"));
  const set = (over: Partial<State>) => writeFileSync(file, JSON.stringify({ ...read(), ...over }));
  stub(dir, "tailscale", `exec "${process.execPath}" "${join(dir, "tailscale.mjs")}" "${file}" "$@"`);
  writeFileSync(join(dir, "tailscale.mjs"), PROGRAM);
  const fresh: State = { serve: {}, certs: true, refuses: "", unread: false, changes: [], ...given };
  writeFileSync(file, JSON.stringify(fresh));
  return { bin: join(dir, "tailscale"), read, set };
}

/** What the program serves with one HTTPS line on PORT to TARGET. */
export const servedAt = (port: number, target: string) => ({
  TCP: { [port]: { HTTPS: true } },
  Web: { [`${TAILNET_NAME}:${port}`]: { Handlers: { "/": { Proxy: target } } } },
});
