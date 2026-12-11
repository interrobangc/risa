// Risa's own .ts modules, run from a node_modules install (RISA-2303). A project that
// pins Risa as a git dependency runs it from node_modules/risa, where Node refuses to
// strip types (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING). bin/risa, run from under a
// node_modules folder, preloads this file for itself and every node it starts
// (NODE_OPTIONS --import): its load hook strips the types of a .ts file inside this
// package with Node's own stripTypeScriptTypes and hands the result on as an ES module.
// Any other file, a .ts of another package included, loads as Node would load it.
// A stopgap: a build step that ships JavaScript replaces it.
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const own = pathToFileURL(fileURLToPath(new URL("../..", import.meta.url))).href;

/**
 * Whether this hook strips the module at `url`: a .ts file inside the package at `root`
 * (a file URL ending in "/").
 * @param {string} url
 * @param {string} [root]
 */
export function ownsUrl(url, root = own) {
  return url.startsWith(root) && url.endsWith(".ts");
}

/**
 * The source with its types stripped, Node's experimental warning for the call kept off
 * stderr (a command's output is read by its callers).
 * @param {string} source
 */
export function strip(source) {
  const emit = process.emitWarning;
  process.emitWarning = /** @type {typeof process.emitWarning} */ (
    (warning, ...rest) => {
      const text = typeof warning === "string" ? warning : warning?.message;
      if (/stripTypeScriptTypes/.test(String(text))) return;
      return emit.call(process, warning, ...rest);
    }
  );
  try {
    return stripTypeScriptTypes(source);
  } finally {
    process.emitWarning = emit;
  }
}

registerHooks({
  load(url, context, nextLoad) {
    if (!ownsUrl(url)) return nextLoad(url, context);
    const source = strip(readFileSync(fileURLToPath(url), "utf8"));
    return { format: "module", source, shortCircuit: true };
  },
});
