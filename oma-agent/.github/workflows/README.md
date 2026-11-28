# GitHub Actions for OMA Agent

## Docker releases

[`oma-docker-release.yml`](oma-docker-release.yml) is the OMA release path. A pushed `v*` tag builds and smoke-tests the CLI and headless runtime image on native Linux amd64 and arm64 runners. The workflow publishes the tested digests as one versioned manifest at `ghcr.io/openmarketing-agency/oma-agent:<tag>` using `GITHUB_TOKEN`. It does not publish Docker Hub tags, a `latest` alias, GitHub Releases, or deployments.

Tag the intended commit with a new version. Do not move an existing tag. Check the run and registry digest before using the image in a deployment. The image records the exact source commit in its install stamp and OCI labels.

## Checks

[`ci.yaml`](ci.yaml) retains Python, JS/TS, native installer and update, remote terminal, plugin catalog, docs and repository checks. A manual dispatch can also run the CLI and native install/update E2E suites. Some inherited checks require Blacksmith runners; workflow definitions here do not change GitHub's enabled state or branch protection.

The upstream stable/canary publishers, Electron builds and E2E, signed GUI installers, upstream Docker and sandbox image publishers, Nix/Termux packaging and docs-site publishing are not part of this distribution. The native shell and PowerShell installers remain supported.
