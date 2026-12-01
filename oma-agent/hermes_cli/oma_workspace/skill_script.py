"""Run an installed OMA skill helper in the launcher-selected Python environment."""

import argparse
import runpy
import sys

from hermes_constants import get_hermes_home
from hermes_cli.oma_workspace.paths import managed_path


_SCRIPTS = {
    "board": ("oma-onboarding", "board.py"),
    "collect": ("oma-creatives", "collect.py"),
    "validate-creatives": ("oma-creatives", "validate_creatives.py"),
    "visual-reference": ("oma-brand", "camofox_visual_reference.py"),
}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("helper", choices=_SCRIPTS)
    parser.add_argument("args", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    skill, filename = _SCRIPTS[args.helper]
    try:
        script = managed_path(get_hermes_home(), "skills", "oma", skill, "scripts", filename)
    except ValueError as exc:
        parser.error(str(exc))
    if not script.is_file():
        parser.error(f"OMA skill helper {args.helper} is not installed in this profile")
    sys.argv = [str(script), *args.args]
    runpy.run_path(str(script), run_name="__main__")


if __name__ == "__main__":
    main()
