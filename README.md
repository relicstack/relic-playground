# Relic Playground

Edit and run [Relic queries](https://github.com/relicstack/relic-queries)
in the [Relic Playground](https://relicstack.github.io/relic-playground/).
The site serves static files. Soufflé runs in your browser in a
WebAssembly worker. When browser storage is available, the Playground
saves your edits to each query.

## Try it

The Playground opens with `get_callers` and the target `emit`. If you
edited this query before, **Reset query** discards your edits and
restores the original query and the inputs for the selected test case.

1. Select the two `send_pair` rows. Each highlights a different call to
   `emit` on line 3 of `example.c`. The calls start at columns 5 and 14.
2. Select the `publish` row. Line 10 calls `emit` through the function
   pointer `callback`.
3. Change **Target** to `retry` and press **Enter**. Line 6 shows the
   recursive call from `retry` to itself.
4. Open **Debug**. Click the line number of a condition to set a
   breakpoint. Press **▶** and step forward to see which rows match
   each condition.
5. In **Facts**, select `calls` to inspect the calls in the example.
   Open **AST** to see the abstract syntax tree for the source.
6. Return to **Query**. Edit the query and press **Ctrl+Enter** to run it.

The C and C++ source files are read-only. The examples use a fixed
version of Relic and can differ from the latest query library.
After the first query runs, you can work offline in the open tab.
Use [Relic](https://github.com/relicstack/relic) to analyze your own source.

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE) for attribution. The built
site includes third-party licenses in `licenses.txt`.
