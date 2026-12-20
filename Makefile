SHELL := /bin/bash
ROOT_DIR := $(CURDIR)

.PHONY: help new build install uninstall pack check test ui focus install-focus-app uninstall-focus-app site dev test-visual logs stitch-dry-run stitch-sync clean

help:
	@echo "Nomon — Zero-Dependency GNOME Shell Extension Infrastructure"
	@echo ""
	@echo "Commands:"
	@echo "  make new NAME=slug [TITLE=\"Name\"]  Scaffold a new extension"
	@echo "  make build [EXT=slug]              Build extension(s) into dist/"
	@echo "  make install [EXT=slug]            Build and install into GNOME Shell"
	@echo "  make uninstall EXT=slug            Uninstall an installed extension"
	@echo "  make pack [EXT=slug]               Package extension(s) as distributable .zip"
	@echo "  make check                         Run sync I/O, monkey-patch, and schema checks"
	@echo "  make test                          Run GJS unit test suite"
	@echo "  make ui                            Open native GTK 4 / Libadwaita manager UI"
	@echo "  make focus                         Open standalone GTK 4 / Libadwaita Focus app"
	@echo "  make install-focus-app             Install ~/.local/bin/nomon-focus and .desktop entry"
	@echo "  make uninstall-focus-app           Remove Focus launcher and .desktop entry"
	@echo "  make site                          Serve docs/ locally on http://localhost:8080"
	@echo "  make dev                           Start an isolated nested GNOME Shell session"
	@echo "  make test-visual [EXT=slug]        Run isolated headless visual screenshot test"
	@echo "  make logs                          Tail GNOME Shell logs for extensions"
	@echo "  make stitch-dry-run                Validate Stitch Loop sync payload without sending"
	@echo "  make stitch-sync                   Sync Git-tracked files to Stitch Loop workspace"
	@echo "  make clean                         Remove dist/ build artifacts"

new:
	@if [ -z "$(NAME)" ]; then echo "Usage: make new NAME=sample-extension [TITLE=\"Sample\"]"; exit 1; fi
	@./scripts/new-extension.sh "$(NAME)" "$(TITLE)"

build:
	@./scripts/build.sh --build $(EXT)

install:
	@./scripts/build.sh --install $(EXT)

uninstall:
	@if [ -z "$(EXT)" ]; then echo "Usage: make uninstall EXT=sample-extension"; exit 1; fi
	@./scripts/build.sh --uninstall "$(EXT)"

pack:
	@./scripts/build.sh --pack $(EXT)

check:
	@./scripts/check.sh

test:
	@gjs -m "$(ROOT_DIR)/tests/runner.js"

ui:
	@gjs -m "$(ROOT_DIR)/tools/manager.js" "$(ROOT_DIR)"

focus:
	@gjs -m "$(ROOT_DIR)/tools/focus.js"

install-focus-app:
	@./scripts/install-focus-app.sh --install

uninstall-focus-app:
	@./scripts/install-focus-app.sh --uninstall

site:
	@python3 -m http.server 8080 --directory "$(ROOT_DIR)/docs"

dev:
	@./scripts/dev.sh $(EXT)

test-visual:
	@./scripts/test-visual.sh $(EXT)

logs:
	@journalctl -f -o cat /usr/bin/gnome-shell | grep --line-buffered -iE 'nomon|error|warning|gjs'

stitch-dry-run:
	@./scripts/stitch-sync.sh --dry-run

stitch-sync:
	@./scripts/stitch-sync.sh

clean:
	@rm -rf "$(ROOT_DIR)/dist"
	@echo "Cleaned dist/."
