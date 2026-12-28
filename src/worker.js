// Each request gets a fresh Emscripten filesystem. No user paths reach the host.


onmessage = async ({ data }) => {
  const { program, facts, inputs, lines, binary } = data;
  let diagnostic = "";
  try {
    const engine = await SOUFFLE({
      wasmBinary: binary,
      thisProgram: "/souffle",
      noInitialRun: true,
      print: () => {},
      printErr: text => { if (diagnostic.length < 8000) diagnostic += text + "\n"; },
    });
    const { FS } = engine;
    FS.mkdir("/facts");
    FS.mkdir("/results");
    for (const [name, content] of Object.entries(facts)) {
      FS.writeFile("/facts/" + name + ".facts", content);
    }
    for (const [name, value] of Object.entries(inputs)) {
      if (!/^target_(name|src|dst)$/.test(name) || /[\n\r\t]/.test(value)) throw Error("Invalid input.");
      FS.writeFile("/facts/" + name + ".facts", value + "\n");
    }
    FS.writeFile("/query.dl", program);
    const status = engine.callMain(["--no-preprocessor", "-w", "-F", "/facts", "-D", "/results", "/query.dl"]);
    if (status || diagnostic.includes("Error:")) throw Error("Soufflé could not evaluate this query.");
    const results = Object.create(null);
    let bytes = 0;
    for (const file of FS.readdir("/results").filter(f => f.endsWith(".csv"))) {
      const path = "/results/" + file;
      bytes += FS.stat(path).size;
      if (bytes > 4 * 1024 * 1024) throw Error("Output exceeds 4 MB. Narrow the query.");
      const text = FS.readFile(path, {encoding: "utf8"}).replace(/\n$/, "");
      results[file.slice(0, -4)] = text ? text.split("\n").map(row => row.split("\t")) : [];
    }
    postMessage({ results });
  } catch (error) {
    const message = (diagnostic.trim() || String(error)).replace(/(query\.dl[^\n]*?line )(\d+)/gi,
      (all, label, n) => n > lines ? label + (n - lines) : all);
    postMessage({ error: message });
  }
};
