// A loose stand-in for @types/node (RISA-1901), read only by the type check
// (tsconfig.json, `pnpm typecheck`): every node: module is `any`, and so are the Node
// globals and the NodeJS type names the JSDoc uses. The default lib's DOM half already
// gives fetch, URL, AbortController, the timers and ImportMeta's url. Add a name here
// only when it removes errors from several files.
declare module "node:*";

declare var process: any;
declare var Buffer: any;

interface ImportMeta {
  dirname: string;
  filename: string;
}

declare namespace NodeJS {
  type ProcessEnv = any;
  type ErrnoException = any;
  type Signals = any;
  type Timeout = any;
}
