#!/usr/bin/env python3
"""The state page of each lifecycle model: models/<model>.md, written from models/<model>.kdl.

  models/pages.py [model...]           write these models' pages (default: every models/*.kdl)
  models/pages.py --check [model...]   write nothing; exit 1 when a page is missing or is not what its model gives

Needs statewalk on PATH, in the version .github/workflows/models.yml pins: the pages are made of its output.
Exit status: 0 written or current, 1 a page is behind its model, 2 statewalk could not run or refused a model.
"""
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

MODELS = Path(__file__).resolve().parent


def statewalk(*args):
    try:
        p = subprocess.run(["statewalk", *args], capture_output=True, text=True, encoding="utf-8")
    except OSError as e:
        fail(f"statewalk could not run: {e}")
    if p.returncode:
        fail(f"statewalk {' '.join(args[:2])} exited {p.returncode}: {(p.stdout + p.stderr).strip()[-2000:]}")
    return p.stdout


def fail(message):
    print(f"pages: {message}", file=sys.stderr)
    sys.exit(2)


def table(heads, rows):
    def line(cells):
        return "| " + " | ".join(str(c).replace("|", "\\|") for c in cells) + " |"
    return ["", line(heads), "|" + "---|" * len(heads), *map(line, rows)]


def page(name):
    model = MODELS / f"{name}.kdl"
    contract = json.loads(statewalk("contract", str(model), "--json"))
    with tempfile.TemporaryDirectory() as out:
        statewalk("check", str(model), "--out", out)
        [diagram] = Path(out).glob("*.mmd")  # named after the model, but not letter for letter
        drawn = diagram.read_text(encoding="utf-8")
    diagrams = re.split(r"\n\n(?=stateDiagram)", drawn.strip())

    lines = [f"<!-- Written by models/pages.py from models/{name}.kdl. Change the model, then run models/pages.py {name}. -->",
             f"# The states of `{name}`", "",
             f"What the model [`{name}.kdl`]({name}.kdl) says. [README.md](README.md) has its rules and how agnt is checked against it."]
    for machine, diagram in zip(contract["machines"], diagrams, strict=True):
        # Notes, guards and effects are in the tables; on the picture they make it unreadable.
        arrows = [re.sub(r" by \w+( \[.*| /.*)?$", "", a) for a in diagram.splitlines() if "-->" in a]
        lines += ["", f"## {machine['name']}", "", "```mermaid", "stateDiagram-v2", *dict.fromkeys(arrows), "```"]
        lines += table(["State", "How it shows", "Note"],
                       [(s["name"], s["observe"] or "", s["description"] or "") for s in machine["states"]])
        if machine["fields"]:
            lines += table(["Data", "How it shows"], [(f["name"], f["observe"] or "") for f in machine["fields"]])
        if machine["actions"]:
            lines += table(["Step", "Who", "What happens", "Only when", "Also changes", "Refused"], [
                (a["name"], ", ".join(a["roles"]), a["description"] or "", a["requires"] or "",
                 "; ".join(dict.fromkeys(a["effects"] + [e for m in a["moves"] for e in m["effects"]] + a["data"])),
                 "; ".join(f"{r['code']} from {', '.join(r['from'])}" for r in a["refusals"])) for a in machine["actions"]])
    rules = [(i["name"], f"`{i['text']}`") for scope in [contract, *contract["machines"]] for i in scope["invariants"]]
    if rules:
        lines += ["", "## What always holds", *table(["Rule", "Condition"], rules)]
    return "\n".join(lines) + "\n"


def main(args):
    check = "--check" in args
    names = [a for a in args if a != "--check"] or sorted(p.stem for p in MODELS.glob("*.kdl"))
    behind = 0
    for name in names:
        path, text = MODELS / f"{name}.md", page(name)
        if not check:
            path.write_text(text, encoding="utf-8")
            print(f"pages: wrote models/{name}.md")
        elif path.exists() and path.read_text(encoding="utf-8") == text:
            print(f"pages: models/{name}.md is current")
        else:
            print(f"pages: models/{name}.md is not what its model gives: run models/pages.py {name}")
            behind += 1
    return 1 if behind else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
