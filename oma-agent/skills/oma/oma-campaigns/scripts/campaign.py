#!/usr/bin/env python3
"""Run the OMA campaign manager through the installed Hermes launcher."""

import subprocess
import sys


def main() -> int:
    try:
        return subprocess.run(
            ["hermes", "--run-module", "hermes_cli.oma_campaigns", *sys.argv[1:]],
            check=False, timeout=600,
        ).returncode
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"Cannot launch the OMA campaign manager: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
