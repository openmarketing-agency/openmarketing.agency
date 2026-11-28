"""The API server remains headless under both its CLI entry points."""

from __future__ import annotations

import argparse

from hermes_cli.subcommands.dashboard import build_dashboard_parser


def _dash(args):  # sentinel handler — identity-compared, never invoked
    return args


def _register(args):
    return args


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    build_dashboard_parser(
        parser.add_subparsers(dest="command"),
        cmd_dashboard=_dash,
        cmd_dashboard_register=_register,
    )
    return parser








def test_serve_and_legacy_dashboard_both_launch_headless():
    parser = _parser()
    for command in ("serve", "dashboard"):
        args = parser.parse_args([command, "--host", "0.0.0.0", "--no-open"])
        assert args.func is _dash
        assert args.headless_backend is True
        assert args.no_open is True
