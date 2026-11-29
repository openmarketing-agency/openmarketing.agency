# GitHub Actions for OMA Agent

OMA Agent is installed from source with the native shell or PowerShell installer. These workflows do not build or publish a standalone Hermes image.

## Checks

[`ci.yaml`](ci.yaml) retains Python, JS/TS, native installer and update, remote terminal, plugin catalog, docs and repository checks. A manual dispatch can also run the CLI and native install/update E2E suites. Some inherited checks require Blacksmith runners; workflow definitions here do not change GitHub's enabled state or branch protection.

The upstream stable/canary publishers, Electron builds and E2E, signed GUI installers, upstream Docker and sandbox image publishers, Nix/Termux packaging and docs-site publishing are not part of this distribution. The native shell and PowerShell installers remain supported.
