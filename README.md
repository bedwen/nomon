<p align="left">
  <img src="assets/nomon-wordmark.svg" alt="nomon" width="300" />
</p>

Zero-dependency monorepo infrastructure for building lightweight, performant, and conflict-free GNOME Shell extensions.

## Architecture

- `extensions/` — Isolated source directory for each extension (`extension.js`, `prefs.js`, `stylesheet.css`, `schemas/`, `metadata.json`).
- `shared/` — Shared zero-dependency core modules (`lifecycle.js`, `async.js`, `settings.js`). Bundled independently into each extension's `lib/shared/` directory during build.
- `tools/manager.js` — Native GTK 4 + Libadwaita extension manager written in pure GJS (`make ui`).
- `scripts/` — Build, installation, scaffolding, and static quality check scripts.

## Quick Start

```bash
# 1. Scaffold a new extension
make new NAME=sample-extension TITLE="Sample Extension"

# 2. Run static checks (sync I/O, monkey-patching, metadata JSON, GSettings schemas)
make check

# 3. Build and install into GNOME Shell
make install

# 4. Launch the native GTK 4 / Libadwaita manager UI
make ui

# 5. Launch an isolated nested GNOME Shell test session
make dev
```

## Performance & Compatibility Principles

1. **No synchronous I/O:** All file and subprocess calls run asynchronously via `shared/async.js`.
2. **Zero memory leaks:** All signals, timers, and cancellables are tracked with `ResourceTracker` (`shared/lifecycle.js`) and disposed in `disable()`.
3. **No raw monkey-patching:** Avoid modifying GNOME Shell prototypes directly; use GNOME's built-in `InjectionManager` only when strictly necessary.
4. **Full isolation:** Each extension uses a unique UUID (`<slug>@nomon.local`), unique GSettings schema, and `.nomon-<slug>-*` prefixed CSS classes.
