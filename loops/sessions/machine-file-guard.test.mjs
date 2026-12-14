// The machine file guard (machine-file-guard.ts, RISA-3937): a session may not print
// ~/.risa/machine.json whole, whose hub.url holds the hub's password.
import { describe, expect, it } from "vitest";
import { bashRefusal, readRefusal } from "./machine-file-guard.ts";

const env = { HOME: "/Users/sample" };

describe("readRefusal", () => {
  it("refuses a Read of the machine file by tilde, absolute path or RISA_MACHINE_CONFIG, naming the masked view", () => {
    const refused = [
      "~/.risa/machine.json",
      "/Users/sample/.risa/machine.json",
      "/Users/other/.risa/machine.json",
      "/Users/sample/.risa/./machine.json",
    ].map((p) => readRefusal(p, env));
    expect(refused.every((why) => why?.includes("risa machine show"))).toBe(true);
    expect(readRefusal("/srv/m.json", { ...env, RISA_MACHINE_CONFIG: "/srv/m.json" })).not.toBeNull();
  });

  it("allows a Read of another file", () => {
    expect(
      ["/Users/sample/.risa/services.json", "/repo/fleet/mmm.machine.json", "/repo/machine.json"].map((p) =>
        readRefusal(p, env),
      ),
    ).toEqual([null, null, null]);
  });
});

describe("bashRefusal", () => {
  it("refuses a command that prints the file whole or its hub line, naming the masked view", () => {
    const refused = [
      "cat ~/.risa/machine.json",
      "jq . ~/.risa/machine.json",
      "jq ~/.risa/machine.json",
      "jq -r .hub.url $HOME/.risa/machine.json",
      "jq --indent 2 . ~/.risa/machine.json",
      "less /Users/sample/.risa/machine.json",
      "head -50 ~/.risa/machine.json | cat",
      "cat < ~/.risa/machine.json",
      "cat<~/.risa/machine.json",
      "cat ~/.risa/./machine.json",
      "cat ~/.risa//machine.json",
      "cat <~/.risa/machine.json",
      "sudo cat ~/.risa/machine.json",
      "ls && echo $(cat ~/.risa/machine.json)",
      "sh -c 'cat ~/.risa/machine.json'",
      'grep -n hub "$HOME/.risa/machine.json"',
    ];
    expect(refused.filter((c) => !bashRefusal(c, env)?.includes("risa machine show"))).toEqual([]);
  });

  it("allows a command that only passes the path along or reads one other key", () => {
    const passed = [
      "risa fleet machines --machine ~/.risa/machine.json",
      "node -e 'console.log(JSON.parse(require(\"fs\").readFileSync(process.argv[1])).lanes)' ~/.risa/machine.json",
      "jq .lanes ~/.risa/machine.json",
      "grep -c lanes ~/.risa/machine.json",
      "cat ~/.risa/services.json",
      "echo ~/.risa/machine.json",
      "risa machine show",
    ];
    expect(passed.filter((c) => bashRefusal(c, env) !== null)).toEqual([]);
  });
});
