# The single entry point for building, testing and linting (ADR-0001 §5).
# CI runs these same targets. Keep this file compatible with GNU Make 3.81.

GOLANGCI_LINT_VERSION := 2.15.0
# Older pnpm can't read the lockfile, nor switch to the version packageManager pins.
PNPM_MIN_MAJOR := 10

GO_TEST_FLAGS := -race -shuffle=on
# The Go conformance suites (ADR-0004 §5): the spec checker itself, and the hub.
CONFORMANCE_PKGS := ./spec/conformance ./hub/internal/conformance

.DEFAULT_GOAL := all
.PHONY: all install pnpm-version build build-spec build-sdk test conformance e2e readme-demo lint lint-go lint-ts fmt check clean

## all: install, build, test and conformance. A fresh clone needs only Go, Node and pnpm.
all: install build test conformance

## install: install JS dependencies from the lockfile. Go modules download on demand.
install: pnpm-version
	pnpm install --frozen-lockfile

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
build:
	pnpm exec tsc -b
	pnpm --filter @koopla/dashboard build
	rm -rf $(DASHBOARD_EMBED)
	cp -R dashboard/dist $(DASHBOARD_EMBED)
	touch $(DASHBOARD_EMBED)/.gitkeep
	go build ./...
	go build -o bin/koopla-hub ./hub/cmd/koopla-hub

## build-spec: build @koopla/spec, whose checker and runner the TS tests import.
build-spec:
	pnpm exec tsc -b spec

## build-sdk: build @koopla/sdk, whose types koopla init's tests read through the fixture apps.
build-sdk: build-spec
	pnpm exec tsc -b sdk-js/tsconfig.lib.json

## test: unit tests for every package, without conformance.
test: build-spec build-sdk
	go test $(GO_TEST_FLAGS) $$(go list ./... | grep -v -e '/spec/conformance$$' -e '/hub/internal/conformance$$')
	pnpm -r test

## conformance: only the suites that run against spec/fixtures.
conformance: build-spec
	go test $(GO_TEST_FLAGS) -v $(CONFORMANCE_PKGS)
	pnpm -r --if-present conformance

## e2e: the quickstart and MCP apps end to end, on real processes: the hub, the CLI and the examples (ADR-0018, ADR-0025).
# The hub is built without the dashboard: the test uses only /api/.
e2e: build-sdk
	pnpm exec tsc -b cli
	go build -o bin/koopla-hub ./hub/cmd/koopla-hub
	pnpm --filter @koopla-examples/shop build
	pnpm --filter @koopla-examples/mailer build
	pnpm --filter @koopla/e2e e2e

## readme-demo: capture the README's demo from a real run, then redraw its SVGs (design/specs/readme.md §4.3).
# Not part of CI: it writes .github/readme/. design's tests check the result.
readme-demo: build-sdk
	pnpm exec tsc -b cli
	go build -o bin/koopla-hub ./hub/cmd/koopla-hub
	node --experimental-transform-types --no-warnings e2e/readme/capture.ts
	pnpm --filter @koopla/design readme

## lint: golangci-lint, tsc, ESLint, Prettier and check-todos.sh, with zero warnings.
lint: lint-go lint-ts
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
	pnpm exec eslint --max-warnings 0 .
	pnpm exec prettier --check .

## fmt: rewrite Go, TS and other files in their canonical format.
fmt:
	golangci-lint fmt ./...
	pnpm exec prettier --write .
	pnpm exec eslint --fix .

## check: everything CI enforces.
check: lint all e2e

## clean: remove build outputs.
clean:
	rm -rf bin spec/dist sdk-js/dist cli/dist dashboard/dist examples/shop/.next examples/mailer/dist $(DASHBOARD_EMBED)
	mkdir -p $(DASHBOARD_EMBED) && touch $(DASHBOARD_EMBED)/.gitkeep
	find . -name '*.tsbuildinfo' -not -path '*/node_modules/*' -delete
