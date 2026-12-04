---
name: oma-operations
description: Diagnose OMA stack and catalog app issues, and plan authorized installs, lifecycle changes, backups, and recovery.
version: 0.1.0
author: Open Marketing Agency (OMA)
license: MIT
platforms: [linux, macos]
metadata:
  hermes:
    tags: [self-hosting, applications, maintenance]
---

# OMA Operations Skill

Use the installed `oma` CLI for OMA stack and catalog app operations. The maintenance profile uses the host permissions of the Agent's OS account, including any Docker access that account already has. Check what the account can actually do; hand off operations that require access it does not have.

## When to Use

- Investigate an unhealthy stack service, an unreachable app, or an app installation failure.
- Plan approved catalog app changes, including installation, restarts, routing, backups, restore, and updates.
- Do not use for campaign configuration, DNS administration outside OMA, or publishing to a CMS.

## Prerequisites

- Identify the intended workspace, host, installation directory, app or service ID, and requested outcome. Confirm that the terminal backend is on the intended host before using host commands.
- Run `oma` from the host installation directory (the parent of `./.oma`), not the Agent profile directory. The native catalog is under `./.oma/catalog-apps`. Use `oma apps --home` only when the operator explicitly identifies a separate legacy catalog instance.
- Fresh production installs run the Agent as the non-root user who invoked `sudo oma install`; older installs may use a different pinned account. Docker access alone does not give commands access to root-owned OMA state. If the necessary access is unavailable, use the OMA Console's **Apps** inventory or check the known service URL if available. Report what could not be inspected and hand off the exact host commands. Do not install a CLI, request new privileges, or change permissions as a workaround.

## How to Run

Use `terminal` with `workdir` set to the confirmed installation directory, for example `terminal(command="oma apps --help", workdir=INSTALL_DIR, timeout=15)`. Inspect installed help before using unfamiliar subcommands. Substitute discovered IDs for `APP` and `TARGET` below.

## Quick Reference

| Need | Command for the intended host |
| --- | --- |
| Stack readiness and diagnostics | `oma status --output json`, `oma doctor --output json` |
| CLI version and executable | `oma cli status --output json` |
| Stack service logs | `oma logs TARGET` (e.g. `agent`, `workspace`, or `console`) |
| Catalog and installed apps | `oma apps catalog list --output json`, `oma apps catalog show APP --output json`, `oma apps status --output json` |
| App diagnostics | `oma apps doctor --output json`, `oma apps status APP --output json`, `oma apps logs APP --tail 100 --since 30m --output json`, `oma apps history --limit 10 --output json` |
| Backups and routes | `oma apps backup list --app APP --output json`, `oma apps domain list APP --output json` |
| Check for updates | `oma apps update APP --check --output json` (catalog/app), `oma updates --output json` (stack), `oma cli updates --output json` (executable) |

## Procedure

1. **Inspect before changing anything.** Use stack diagnostics for Agent or Console issues, and app status, bounded logs, and the installed catalog for app issues. Reuse a suitable installed app rather than reinstalling it. An uninitialized catalog is a setup prerequisite, not evidence that an app is missing. `oma apps init` initializes the bundled catalog and Traefik; leave it to the operator unless setup was requested and the current account already has authorized access.
2. **Preview a scoped change.** For app commands that support planning, run the exact intended operation with `--plan --output json`, such as `oma apps install APP --plan --output json`. Check the exit code, `ok`, `error`, `warnings`, `op_id`, and returned plan. Confirm targets, dependencies, service interruption, data effects, and any required confirmation. A plan does not grant permission. If a command does not support a preview (including stack lifecycle and upgrades), describe its impact before handing it off or running it with the required authorization.
3. **Apply only what was authorized.** For the approved plan, rerun the same app command without `--plan`. Confirm with the operator before destructive changes, credential changes, or restarts. Do not auto-fill `--confirm`, widen to `--all`, or schedule recurring work unless requested. If the action goes through the Console or a host operator, record that it was handed off, not applied by the agent.
4. **For backup or recovery, preserve the existing repository and identity.** Confirm the selected app and backup availability before operations that require a backup. Preview a backup with `oma apps backup run --app APP --plan --output json`. An app backup can briefly interrupt service. For restore, choose an explicit snapshot ID and preview `oma apps restore APP --snapshot SNAPSHOT --plan --output json`. Restore replaces app data; use `--confirm APP` only after approval for that exact restore. Select `--with-config` only if restoring app configuration was also requested.

## Kanban handoff

- Diagnose and try the smallest safe, authorized fix yourself, then verify the result. Complete the card when the issue is resolved or confirmed recovered and no operator action remains. An unknown original cause alone is not a reason to block a recovered incident.
- Block only when you cannot proceed with the tools, access, and authorization you have, or when a human decision or input is genuinely required. In `kanban_block`, put the evidence and what you tried in `reason`; use `user_summary` for the exact next action or decision the operator needs. Do not include credentials or raw logs.

## Pitfalls

- Do not edit managed Compose or catalog files, bypass release signature validation, or use direct Docker changes to override OMA state. Stack, CLI binary, and app/catalog upgrades are separate operations. App update can replace the catalog even when targeting one app.
- Domain registration does not update external DNS, open firewalls, or necessarily change the CMS canonical URL. An installed app and a reachable URL do not grant CMS write access.
- `oma apps credentials` returns unredacted secrets. Do not use it for routine diagnosis or read credential files into model context. Keep secret values out of arguments, logs, and task updates; ask the operator to handle them privately.
- App exit 8 requires human review; exit 7 means rollback failed, so stop and escalate with the operation ID. On exit 6, report the failed change and successful rollback; diagnose before retrying.

## Verification

- Recheck stack or app status. Use `oma apps verify APP --output json` for authorized functional verification of a running app; it can create temporary test records. For apps intentionally stopped or removed, verify that state without starting them. Check the expected route separately if routing was in scope.
- Inspect per-target results, not just the exit code. Report the target, observed state, verified URL (if any), operation or snapshot IDs, and blockers. Distinguish a verified result from a preview, a reachability check, or an operator handoff.
