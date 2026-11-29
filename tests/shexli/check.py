"""Reads shexli's JSON report on stdin and fails on any finding not in ALLOWED.

Usage: shexli --format json DIR | python3 -I check.py DIR
"""

import json
import sys

# (rule, file in the package) -> why it's a false positive. A finding is
# allowed only when all of its evidence is in that file.
ALLOWED = {
    ("EGO-M-004", "metadata.json"): (
        "shexli calls every shell-version above 50 an implausible future "
        "release; GNOME 51 is out and tested (tests/integration/versions)."
    ),
    ("EGO-C49-003", "ui/compat.js"): (
        "maximize/unmaximize(Meta.MaximizeFlags) only runs before GNOME 49 "
        "(SHELL_MAJOR < 49)."
    ),
    ("EGO-C49-004", "ui/compat.js"): (
        "get_maximized() only runs before GNOME 49 (SHELL_MAJOR < 49)."
    ),
    ("EGO-C49-005", "ui/compat.js"): (
        "set_pointer_visible() only runs when inhibit_cursor_visibility() "
        "is missing (before GNOME 48)."
    ),
}


def package_path(path: str, root: str) -> str:
    return path.removeprefix(root).lstrip("/")


def main() -> int:
    root = sys.argv[1].rstrip("/")
    report = json.load(sys.stdin)
    failed = []
    used = set()
    for finding in report["findings"]:
        rule = finding["rule_id"]
        files = {package_path(e["path"], root) for e in finding["evidence"]}
        keys = {(rule, f) for f in files}
        if files and keys <= ALLOWED.keys():
            used |= keys
            continue
        failed.append(finding)

    for finding in failed:
        print(f"{finding['rule_id']} ({finding['severity']}): {finding['message']}")
        for e in finding["evidence"]:
            line = f":{e['line']}" if e.get("line") else ""
            print(f"  --> {package_path(e['path'], root)}{line}")
            if e.get("snippet"):
                print(f"      {e['snippet'].splitlines()[0]}")
        if finding.get("source_url"):
            print(f"  = help: {finding['source_url']}")
        print()

    for rule, path in sorted(ALLOWED.keys() - used):
        print(f"note: allowed {rule} in {path} no longer fires; remove it from tests/shexli/check.py")

    allowed = len(report["findings"]) - len(failed)
    print(f"shexli: {len(failed)} finding(s), {allowed} allowed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
