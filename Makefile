# The single entry point for building, testing and linting (ADR-0001 §5).
# CI runs these same targets. Keep this file compatible with GNU Make 3.81.

GOLANGCI_LINT_VERSION := 2.15.0
# GoReleaser builds the release archives (ADR-0029 §4).
GORELEASER_VERSION := 2.20.5
# The version make dist stamps into every artefact. The release workflow sets it.
KOOPLA_VERSION ?= 0.0.0-dev
# Older pnpm can't read the lockfile, nor switch to the version packageManager pins.
PNPM_MIN_MAJOR := 10

GO_TEST_FLAGS := -race -shuffle=on
# The Go conformance suites (ADR-0004 §5): the spec checker itself, and the hub.
CONFORMANCE_PKGS := ./spec/conformance ./hub/internal/conformance

# The Python workspace (ADR-0033 §11). uv installs the Python that
# .python-version pins. make test runs each member's tests but the conformance
# ones, which make conformance runs.
PY_SRC := spec/python sdk-py cli/python examples/invoicer-py examples/billing-api
PY_TESTS := spec/python/tests sdk-py/tests cli/python/tests examples/invoicer-py/tests examples/billing-api/tests
PY_CONFORMANCE := spec/python/tests/test_conformance.py sdk-py/tests/conformance
# The distributions make build-py builds into build/python/ and smoke-tests.
PY_DISTS := koopla-spec koopla
# How Python tools run. CI's Python 3.11 job syncs its own environment first.
UV_RUN := uv run --frozen

.DEFAULT_GOAL := all
.PHONY: all install pnpm-version uv-version build build-dashboard build-dist build-py build-spec build-sdk build-cli test test-go test-js test-py conformance conformance-py e2e dev-load readme-demo site lighthouse dist smoke draft-notes lint lint-go lint-ts lint-py lint-sh fmt check clean

## all: install, build, test and conformance. A fresh clone needs only Go, Node, pnpm and uv.
all: install build test conformance

## install: install JS and Python dependencies from their lockfiles. Go modules download on demand.
install: pnpm-version uv-version
	pnpm install --frozen-lockfile
	uv sync --all-packages --frozen

# pyproject.toml pins uv's version, and uv says so when it differs.
uv-version:
	@command -v uv >/dev/null 2>&1 || { echo "make install needs uv: https://docs.astral.sh/uv/getting-started/installation/" >&2; exit 1; }

pnpm-version:
	@installed=$$(pnpm --version 2>/dev/null || true); \
	major=$${installed%%.*}; \
	case "$$major" in ''|*[!0-9]*) major=0 ;; esac; \
	if [ "$$major" -lt $(PNPM_MIN_MAJOR) ]; then \
		echo "make install needs pnpm $(PNPM_MIN_MAJOR) or later, found '$${installed:-none}'." >&2; \
		echo "Install it: corepack enable, or npm i -g pnpm@$(PNPM_MIN_MAJOR). Either way, pnpm then switches to the version package.json pins." >&2; \
		exit 1; \
	fi

# The hub embeds the dashboard's build from here (ADR-0001 §6).
DASHBOARD_EMBED := hub/internal/dashboard/dist

## build: typecheck and build every package, plus the hub binary in bin/ with the dashboard embedded.
build: build-dist
	pnpm --filter @koopla/site build
	go build ./...
	go build -o bin/koopla-hub ./hub/cmd/koopla-hub
	$(MAKE) build-py

## build-dashboard: build the dashboard and copy it where the hub embeds it.
build-dashboard:
	pnpm --filter @koopla/dashboard build
	rm -rf $(DASHBOARD_EMBED)
	cp -R dashboard/dist $(DASHBOARD_EMBED)
	touch $(DASHBOARD_EMBED)/.gitkeep

## build-dist: what make dist packs: every TypeScript package, and the dashboard in the hub. dist.sh builds the rest.
build-dist:
	pnpm exec tsc -b
	$(MAKE) build-dashboard

## build-py: build the Python wheels into build/python/, then install them in a fresh environment and check a fixture.
build-py:
	rm -rf build/python
	for dist in $(PY_DISTS); do uv build --quiet --package $$dist --out-dir build/python || exit 1; done
	uv venv --quiet build/python/smoke
	uv pip install --quiet --python build/python/smoke build/python/*.whl
	build/python/smoke/bin/python scripts/python-smoke.py

## build-spec: build @koopla/spec, whose checker and runner the TS tests import.
build-spec:
	pnpm exec tsc -b spec

## build-sdk: build @koopla/sdk, whose types koopla init's tests read through the fixture apps.
build-sdk: build-spec
	pnpm exec tsc -b sdk-js/tsconfig.lib.json

## build-cli: build the CLI (koopla), whose reference export the site's content tests and build import (ADR-0028 §6).
build-cli: build-sdk
	pnpm exec tsc -b cli

## test: unit tests for every package, without conformance: test-go, test-js and test-py, which CI runs as three jobs.
test: test-go test-js test-py

## test-go: the Go packages' tests, with the race detector.
test-go:
	go test $(GO_TEST_FLAGS) $$(go list ./... | grep -v -e '/spec/conformance$$' -e '/hub/internal/conformance$$')

## test-js: every pnpm package's tests.
test-js: build-spec build-sdk build-cli
	pnpm -r test

## test-py: the Python members' tests, without conformance.
test-py:
	$(UV_RUN) pytest $(PY_TESTS) $(addprefix --ignore=,$(PY_CONFORMANCE))

## conformance: only the suites that run against spec/fixtures.
conformance: build-spec
	go test $(GO_TEST_FLAGS) -v $(CONFORMANCE_PKGS)
	pnpm -r --if-present conformance
	$(MAKE) conformance-py

## conformance-py: the Python members' conformance tests.
conformance-py:
	$(UV_RUN) pytest $(PY_CONFORMANCE)

## e2e: the quickstart, MCP apps, a desktop app, koopla dev and the OpenAPI adapter end to end, on real processes: the hub, the CLI and the examples (ADR-0018, ADR-0025, ADR-0031, ADR-0036, ADR-0037).
# The hub is built without the dashboard: the test uses only /api/.
e2e: build-cli
	go build -o bin/koopla-hub ./hub/cmd/koopla-hub
	pnpm exec tsc -b adapters/openapi
	pnpm --filter @koopla-examples/shop build
	pnpm --filter @koopla-examples/mailer build
	pnpm --filter @koopla-examples/notifier build
	pnpm --filter @koopla-examples/notifier exec install-electron
	pnpm --filter @koopla/e2e e2e

## dev-load: koopla dev full screen at 160x44 under script(1) at 50 events a second for 60 s: frames, key latency and a screenshot in e2e/.out/ (ADR-0036 §13).
# Not part of CI: it needs script(1) and takes over a minute. OUT=<dir> writes elsewhere.
dev-load: build-cli
	go build -o bin/koopla-hub ./hub/cmd/koopla-hub
	pnpm --filter @koopla-examples/shop build
	node --experimental-transform-types --no-warnings e2e/scripts/dev-load.ts $(if $(OUT),--out $(OUT))

## readme-demo: capture the README's demo from a real run, then redraw its SVGs (design/specs/readme.md §4.3).
# Not part of CI: it writes .github/readme/. design's tests check the result.
readme-demo: build-cli
	go build -o bin/koopla-hub ./hub/cmd/koopla-hub
	node --experimental-transform-types --no-warnings e2e/readme/capture.ts
	pnpm --filter @koopla/design readme

## site: build koopla.dev into site/dist/, then check the built pages (ADR-0027 §10).
## The docs import koopla/reference and @koopla/spec/validate from their dist/ (ADR-0028 §6).
site: build-cli
	pnpm --filter @koopla/site build
	pnpm --filter @koopla/site test:dist

## lighthouse: Lighthouse CI on site/dist/, reports in site/.lighthouseci/ (ADR-0027 §9). Needs Google Chrome.
lighthouse: site
	@if [ -n "$$CHROME_PATH" ]; then found=$$( [ -x "$$CHROME_PATH" ] && echo "$$CHROME_PATH" ); \
	elif [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then found=mac; \
	else found=$$(command -v google-chrome google-chrome-stable chromium chromium-browser 2>/dev/null | head -n 1); fi; \
	if [ -z "$$found" ]; then \
		echo "make lighthouse needs Google Chrome, found '$${CHROME_PATH:-none}'." >&2; \
		echo "Install Chrome, or set CHROME_PATH to a Chrome or Chromium executable." >&2; \
		exit 1; \
	fi
	pnpm --filter @koopla/site lighthouse

## dist: every release artefact in dist/ for KOOPLA_VERSION: hub archives, checksums, install.sh, the image (with docker buildx) and the npm tarballs (ADR-0029 §4).
dist: build-dist
	@installed=$$(goreleaser --version 2>/dev/null | awk '/^GitVersion:/ { print $$2 }'); \
	if [ "$$installed" != "$(GORELEASER_VERSION)" ]; then \
		echo "make dist needs goreleaser $(GORELEASER_VERSION), found '$${installed:-none}'." >&2; \
		echo "Install it: go install github.com/goreleaser/goreleaser/v2@v$(GORELEASER_VERSION)" >&2; \
		exit 1; \
	fi
	KOOPLA_VERSION=$(KOOPLA_VERSION) release/dist.sh

## smoke: install and run every artefact in dist/ on this machine (ADR-0029 §8).
smoke:
	release/smoke.sh --from dist dist

## draft-notes: draft site/src/content/releases/<VERSION>.md from the PRs merged since the last tag (ADR-0029 §11).
draft-notes:
	@if [ -z "$(VERSION)" ]; then echo "usage: make draft-notes VERSION=0.1.0" >&2; exit 1; fi
	node release/src/main.ts $(VERSION)

## lint: golangci-lint, tsc, astro check, ESLint, Prettier, ruff, mypy, import-linter, shellcheck and check-todos.sh, with zero warnings.
lint: lint-go lint-ts lint-py lint-sh
	scripts/check-todos.sh

lint-go:
	@installed=$$(golangci-lint version --short 2>/dev/null || true); \
	if [ "$$installed" != "$(GOLANGCI_LINT_VERSION)" ]; then \
		echo "make lint needs golangci-lint $(GOLANGCI_LINT_VERSION), found '$${installed:-none}'." >&2; \
		echo "Install it: curl -sSfL https://golangci-lint.run/install.sh | sh -s -- -b \$$(go env GOPATH)/bin v$(GOLANGCI_LINT_VERSION)" >&2; \
		exit 1; \
	fi
	golangci-lint run ./...

lint-ts:
	pnpm exec tsc -b
	pnpm --filter @koopla/site check
	pnpm exec eslint --max-warnings 0 .
	pnpm exec prettier --check .

lint-py:
	$(UV_RUN) ruff check .
	$(UV_RUN) ruff format --check .
	$(UV_RUN) mypy $(PY_SRC)
	$(UV_RUN) lint-imports

lint-sh:
	@command -v shellcheck >/dev/null 2>&1 || { echo "make lint needs shellcheck: https://github.com/koalaman/shellcheck#installing" >&2; exit 1; }
	shellcheck release/*.sh scripts/*.sh

## fmt: rewrite Go, TS and other files in their canonical format.
fmt:
	golangci-lint fmt ./...
	pnpm exec prettier --write .
	pnpm exec eslint --fix .
	$(UV_RUN) ruff format .
	$(UV_RUN) ruff check --fix .

## check: everything CI enforces.
check: lint all e2e lighthouse

## clean: remove build outputs.
clean:
	rm -rf bin dist build spec/dist sdk-js/dist cli/dist dashboard/dist site/dist site/.astro site/.lighthouseci examples/shop/.next examples/mailer/dist examples/notifier/dist $(DASHBOARD_EMBED)
	mkdir -p $(DASHBOARD_EMBED) && touch $(DASHBOARD_EMBED)/.gitkeep
	find . -name '*.tsbuildinfo' -not -path '*/node_modules/*' -delete
