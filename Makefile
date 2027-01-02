SHELL := /bin/bash
ROOT_DIR := $(CURDIR)
EXT_TARGETS := $(strip $(value EXT) $(value EXTS))
SQUOTE := '
# Single-quote a value for bash so globs and shell metacharacters cannot expand or inject
SHELL_QUOTE = '$(subst $(SQUOTE),$(SQUOTE)"$(SQUOTE)"$(SQUOTE),$(1))'
EXT_ARGS = $(foreach t,$(EXT_TARGETS),$(call SHELL_QUOTE,$(t)))
COEXISTENCE_FLAG := $(if $(filter 1 true yes on,$(strip $(value COEXISTENCE))),--coexistence)

.PHONY: help new build install update uninstall pack pot i18n-pot check test ui install-manager-app uninstall-manager-app focus install-focus-app uninstall-focus-app site dev test-visual logs clean

help:
	@echo "Nomon — Zero-Dependency GNOME Shell Extension Infrastructure"
	@echo ""
	@echo "Commands:"
	@echo "  make new NAME=slug [TITLE=\"Name\"]       Scaffold a new extension"
	@echo "  make build [EXT=slug | EXTS=\"a b\"]      Build all or selected extension(s) into dist/"
	@echo "  make install [EXT=slug | EXTS=\"a b\"]    Install core extensions (or selected; EXTS=all includes experimental)"
	@echo "  make update                             Pull latest changes and update only currently installed extensions"
	@echo "  make uninstall EXT=slug | EXTS=\"a b\"    Uninstall selected extension(s) (or EXTS=all)"
	@echo "  make pack [EXT=slug | EXTS=\"a b\"]       Package all or selected extension(s) as .shell-extension.zip"
	@echo "  make pot [EXT=slug | EXTS=\"a b\"]        Extract gettext .pot translation template(s) (alias: i18n-pot)"
	@echo "  make check                              Run sync I/O, monkey-patch, and schema checks"
	@echo "  make test                               Run GJS unit test suite"
	@echo "  make ui                                 Open native GTK 4 / Libadwaita manager UI"
	@echo "  make install-manager-app                Install ~/.local/bin/nomon-manager and .desktop entry"
	@echo "  make uninstall-manager-app              Remove Manager launcher and .desktop entry"
	@echo "  make focus                              Open standalone GTK 4 / Libadwaita Focus app"
	@echo "  make install-focus-app                  Install ~/.local/bin/nomon-focus and .desktop entry"
	@echo "  make uninstall-focus-app                Remove Focus launcher and .desktop entry"
	@echo "  make site                               Serve docs/ locally on http://127.0.0.1:8080"
	@echo "  make dev [EXT=slug]                     Start an isolated nested GNOME Shell session"
	@echo "  make test-visual [EXT=slug | EXTS=\"a b\"] [COEXISTENCE=1]  Run isolated headless visual screenshot test"
	@echo "  make logs                               Tail GNOME Shell logs for extensions"
	@echo "  make clean                              Remove dist/ build artifacts"

new:
	@$(if $(strip $(value NAME)),./scripts/new-extension.sh -- $(call SHELL_QUOTE,$(value NAME)) $(call SHELL_QUOTE,$(value TITLE)),echo 'Usage: make new NAME=sample-extension [TITLE="Sample"]'; exit 1)

build:
	@./scripts/build.sh --build $(if $(EXT_TARGETS),-- $(EXT_ARGS))

install:
	@./scripts/build.sh --install $(if $(EXT_TARGETS),-- $(EXT_ARGS))

update:
	@./scripts/update.sh

uninstall:
	@$(if $(EXT_TARGETS),./scripts/build.sh --uninstall -- $(EXT_ARGS),echo 'Usage: make uninstall EXT=slug | EXTS="slug1 slug2" | EXTS=all' >&2; exit 1)

pack:
	@./scripts/build.sh --pack $(if $(EXT_TARGETS),-- $(EXT_ARGS))

pot:
	@./scripts/extract-pot.sh $(if $(EXT_TARGETS),-- $(EXT_ARGS))

i18n-pot: pot

check:
	@./scripts/check.sh

test:
	@if [ -z "$$DISPLAY" ] && [ -z "$$WAYLAND_DISPLAY" ] && command -v xvfb-run >/dev/null 2>&1; then \
		GSETTINGS_BACKEND="$${GSETTINGS_BACKEND:-memory}" xvfb-run -a gjs -m "$(ROOT_DIR)/tests/runner.js"; \
	else \
		GSETTINGS_BACKEND="$${GSETTINGS_BACKEND:-memory}" gjs -m "$(ROOT_DIR)/tests/runner.js"; \
	fi

ui:
	@gjs -m "$(ROOT_DIR)/tools/manager.js" "$(ROOT_DIR)"

install-manager-app:
	@./scripts/install-manager-app.sh --install

uninstall-manager-app:
	@./scripts/install-manager-app.sh --uninstall

focus:
	@gjs -m "$(ROOT_DIR)/tools/focus.js"

install-focus-app:
	@./scripts/install-focus-app.sh --install

uninstall-focus-app:
	@./scripts/install-focus-app.sh --uninstall

site:
	@python3 -I -m http.server 8080 --bind 127.0.0.1 --directory "$(ROOT_DIR)/docs"

dev:
	@./scripts/dev.sh $(if $(strip $(value EXT)),-- $(call SHELL_QUOTE,$(value EXT)))

test-visual:
	@./scripts/test-visual.sh $(COEXISTENCE_FLAG) $(if $(EXT_TARGETS),-- $(EXT_ARGS))

logs:
	@journalctl -f -o cat /usr/bin/gnome-shell | grep --line-buffered -iE 'nomon|error|warning|gjs'

clean:
	@rm -rf "$(ROOT_DIR)/dist"
	@echo "Cleaned dist/."
