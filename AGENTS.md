# Nomon Contributor & Automation Guide

## Local CI Parity Commands

Run these commands locally before opening or updating a pull request to match GitHub Actions CI:

```bash
# Full static quality, architecture, security, OPSEC, and ShellCheck verification
# Fails loudly if any required tool (node, python3, shellcheck, gjs, glib-compile-schemas) is missing
./scripts/check.sh --strict

# Standard static check (warns instead of failing when optional local tools are absent)
make check

# Run the headless GJS unit and contract test suite
# Per-test timeout defaults to 15000 ms via NOMON_TEST_TIMEOUT_MS (e.g. NOMON_TEST_TIMEOUT_MS=5000 make test)
make test

# Build all extensions into dist/ and compile GSettings schemas
make build

# Package all extensions as .shell-extension.zip archives (requires zip and glib-compile-schemas)
make pack
```

## Native Pre-Commit Hook Setup

Enable the repository's zero-dependency native pre-commit hook once per clone:

```bash
git config core.hooksPath .githooks
```

The hook snapshots staged Git index content into an isolated temporary directory and validates it independently of unstaged working tree edits, checking staged shell scripts (`bash -n` and `shellcheck` when installed), staged JavaScript/ESM syntax (`gjs` or `node`), and staged OPSEC/secret hygiene before every commit.

## Architecture Boundaries

- **`extensions/<slug>/`**: Each extension is fully isolated with its own `metadata.json` (targeting GNOME Shell `50` and `51`), unique UUID (`<slug>@nomon.local`), unique GSettings schema, and `.nomon-<slug>-*` scoped CSS classes. Never import across extensions.
- **Unidirectional layering** (enforced by `scripts/check.sh`):
  - `logic/` and `shared/*Logic.js`: Pure JavaScript with zero `gi://`, `resource:///`, `ui/`, or `services/` imports.
  - `services/`: Async GI/D-Bus/subprocess integration; must not import from `ui/`.
  - `ui/`: Shell (`St`/`Clutter`) or GTK 4 / Libadwaita views; must not import from `services/`.
- **`shared/`**: Zero-dependency core modules (`async.js`, `lifecycle.js`, `settings.js`, `designTokens.js`, `packageUpdateService.js`, etc.) bundled into each extension's `lib/shared/` during `make build`.
- **`tools/`**: Native GTK 4 + Libadwaita desktop applications (`tools/manager.js`, `tools/focus.js`) following the same unidirectional layering.
- **`tests/`**: Headless GJS test suite (`tests/runner.js` + `tests/harness.js`). Every `tests/*.test.js` file must be imported in `tests/runner.js`.

## Engineering & Security Guardrails

- **Zero synchronous I/O**: Use `shared/async.js` for all file, subprocess, and D-Bus operations; never call sync GLib/Gio APIs on the main loop.
- **Zero prototype monkey-patching**: Use public GNOME Shell APIs and `InjectionManager` only when strictly required.
- **Lifecycle safety**: Track all signals, timers, and `Gio.Cancellable` handles with `ResourceTracker` (`shared/lifecycle.js`) and dispose them in `disable()`.
- **GPU-composited animations only**: Never pass `x`, `y`, `width`, or `height` to Clutter `.ease()`.
- **Offline-by-default & subprocess hygiene**: No unintended network APIs, no shell string execution (`sh -c` / `GLib.spawn_command_line_async`), always pass explicit argv arrays, and always invoke Python with isolated mode (`python3 -I`).
- **Workflow & OPSEC hygiene**: Pin all GitHub Actions to full 40-char commit SHAs (or `@sha256:` for Docker), pass untrusted workflow inputs via `env:`, keep all code/docs/commits/PRs in English, and never commit tokens or secrets.
