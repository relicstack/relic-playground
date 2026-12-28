// Bundle only the known Relic includes. Soufflé runs without an OS preprocessor.
export function prepare(data, query, stdlib = true) {
  const included = new Set();
  const parts = [];
  function include(path) {
    if (included.has(path)) return;
    if (!Object.hasOwn(data.includes, path)) throw Error("Unknown include " + path);
    included.add(path);
    parts.push(expand(data.includes[path], path.split("/")[0]));
  }
  function expand(text, directory = "") {
    return text.replace(/^[ \t]*#include[ \t]+"([^"\n]+)"[ \t]*(?:\/\/.*)?$/gm, (_, name) => {
      include(name.includes("/") || !directory ? name : directory + "/" + name);
      return "";
    }).replace(/^[ \t]*#pragma once[ \t]*$/gm, "");
  }
  include(stdlib ? "lib/stdlib.dl" : "schema/cpp.dl");
  const source = expand(query);
  const header = parts.join("\n") + "\n";
  return { program: header + source, lines: header.split("\n").length - 1 };
}

export function declarations(text) {
  const relations = new Map();
  for (const match of text.matchAll(/^[ \t]*\.decl\s+(\w+)\s*\(([^)]*)\)/gm)) {
    const args = match[2].split(",").filter(s => s.trim()).map(s => s.trim().split(/\s*:\s*/));
    relations.set(match[1], { name: match[1], args, doc: match[0].trim() });
  }
  return relations;
}

// Keep the runtime in memory across runs. Recreate the worker to discard all
// interpreter state and allow immediate cancellation of synchronous WebAssembly.
let runtime;
async function loadRuntime() {
  const read = async file => {
    const response = await fetch(new URL(file, import.meta.url));
    if (!response.ok) throw Error("Unable to load " + file);
    return response;
  };
  const [glue, worker, wasm] = await Promise.all(["souffle.js","worker.js","souffle.wasm"].map(read));
  const script = new Blob([await glue.text(), "\n", await worker.text()], {type:"text/javascript"});
  return {url:URL.createObjectURL(script), binary:new Uint8Array(await wasm.arrayBuffer())};
}

export async function evaluate(data, example, query, inputs, stdlib, signal) {
  const { program, lines } = prepare(data, query, stdlib);
  const schema = declarations(program);
  const facts = {...data.policy, ...example.facts};
  runtime ??= loadRuntime().catch(error => { runtime = null; throw error; });
  const {url, binary} = await runtime;
  const results = await new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(url);
    const timer = setTimeout(() => finish(Error("Query stopped after 15 seconds.")), 15000);
    function cancel() { finish(signal.reason); }
    function finish(error, rows) {
      worker.terminate();
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(rows);
    }
    signal?.addEventListener("abort", cancel, {once:true});
    worker.onmessage = ({data}) => finish(data.error ? Error(data.error) : null, data.results);
    worker.onerror = event => finish(Error(event.message || "Could not load the WebAssembly engine."));
    worker.postMessage({program, facts, inputs, lines, binary});
  });
  const outputs = Object.create(null);
  for (const [name, rows] of Object.entries(results)) {
    const args = schema.get(name)?.args || [];
    outputs[name] = { columns: args.map(a => a[0]), types: args.map(a => a[1]),
      total: rows.length, rows: rows.slice(0,2000), truncated: rows.length > 2000 };
  }
  return outputs;
}
