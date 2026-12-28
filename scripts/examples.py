"""Generate read-only, file-relative Relic snapshots from the pinned query fixtures."""
import json
from pathlib import Path
import subprocess
import tempfile

root = Path("/relic")
library = root / "queries"
output = Path("/out")
examples = {}
for path in sorted((library / "queries").glob("*.dl")):
    folder = library / "tests/cpp" / path.stem
    files = sorted(folder.glob("*.c")) + sorted(folder.glob("*.cpp"))
    with tempfile.TemporaryDirectory() as db:
        subprocess.run(["relic", "create-db", *files, "--lang", "cpp", "--project-root",
                        folder, "-o", db], check=True)
        facts = {}
        for file in sorted(Path(db).glob("*.facts")):
            data = file.read_text().replace(str(folder) + "/", "").replace(str(folder), ".")
            facts[file.stem] = data
    cases = json.loads((folder / "expected.json").read_text())
    examples[path.stem] = {
        "query": path.read_text(),
        "cases": [{"title": case["case"], "input": case.get("input", {})} for case in cases],
        "sources": {f.name: f.read_text() for f in files + sorted(folder.glob("*.h"))},
        "facts": facts,
    }

includes = {f"{p.parent.name}/{p.name}": p.read_text()
            for directory in [root / "model/schema", library / "lib"]
            for p in directory.glob("*.dl")}
policy = {p.stem: p.read_text() for p in (library / "data/cpp").glob("*.facts")}
data = json.dumps(dict(examples=examples, includes=includes, policy=policy), separators=(",", ":"))
if "/relic/" in data or "/tmp/" in data:
    raise ValueError("Unexpected build path in example data")
(output / "examples.json").write_text(data)
print(f"Extracted {len(examples)} examples and {sum(len(e['cases']) for e in examples.values())} cases")
expected = {name: json.loads((library / "tests/cpp" / name / "expected.json").read_text())
            for name in examples}
(output / "expected.json").write_text(json.dumps(expected))
(output / "notices.txt").write_text("\n".join(
    p.read_text() for p in (root / "NOTICE", library / "NOTICE")))
