# Relic Playground

Edit and run [Relic queries](https://github.com/relicstack/relic-queries) in a browser.
Soufflé runs in a WebAssembly worker. The site serves static files and keeps
your query edits in browser storage when available.

## Try it

The playground opens with `get_callers` and the target `emit`. Click the two
`send_pair` rows. Both take you to line 3, but each highlights a different
call. The third row takes you to a call through a function pointer.

- Change **Target** to `retry` and press **Enter** to find a recursive call.
- Open **Debug**, click a condition's line number, and press **▶**. Step
  forward to see which bindings survive each join.
- Use **Facts** to inspect the rows that went into the query. Open **AST**
  to see where those rows came from in the source.
- Edit the query and press **Ctrl+Enter**. **Reset query** restores the
  original query and the selected case's inputs.

The C and C++ source files are read-only. The build runs
[Relic](https://github.com/relicstack/relic) on the query library's test
files and bundles the extracted facts. Once the first query runs, you can
work offline in the open tab. Analyzing your own source still requires Relic.

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE) for attribution. The built
site includes third-party licenses in `licenses.txt`.
