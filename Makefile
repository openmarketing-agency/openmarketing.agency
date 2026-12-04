.PHONY: dev dev-native dev-background dev-console dev-clean reconfigure clean-docker clean-docker-dry-run dev-install _dev-cli _dev-image build-cli build-agent build-native-agent build-console oma-alias
compose = docker compose --project-directory .
dev_cli = $${OMA_BIN:-$$(pwd -P)/oma-cli/dist/oma}

# Alias for building the native Agent archive.
build-agent: build-native-agent

# Build a checksummed native Agent archive for OMA_BUILD_VERSION in OMA_BUILD_OUT.
build-native-agent:
	bash oma/build-native-agent.sh "$${OMA_BUILD_VERSION:?Set OMA_BUILD_VERSION}" "$${OMA_BUILD_OUT:?Set OMA_BUILD_OUT}"

# Build the standalone console production image.
build-console:
	bash oma/build.sh console

# Install locked CLI dependencies and compile oma-cli/dist/oma for this machine.
build-cli:
	cd oma-cli && bun install --frozen-lockfile && bun run build --current

# Print a shell alias for the checkout CLI without changing shell startup files.
oma-alias:
	@printf '%s\n' "alias oma-dev='./oma-cli/dist/oma'"

# Build the checkout CLI unless an absolute OMA_BIN is supplied.
_dev-cli:
	@case "$$(uname -s)" in Darwin|Linux) ;; *) printf '%s\n' 'Local development requires macOS or Linux.' >&2; exit 1;; esac
	@if [ -z "$${OMA_BIN:-}" ]; then $(MAKE) build-cli; fi
	@case "$(dev_cli)" in /*) ;; *) printf '%s\n' 'Set OMA_BIN to the absolute path to oma.' >&2; exit 1;; esac

# Rebuild the native Agent for the stopped dev stack without resetting its data.
dev-install: _dev-cli
	"$(dev_cli)" dev-setup

# Alias for foreground development on macOS and Linux.
dev: dev-native

# Build the non-root console dev image for this checkout owner's UID and GID.
_dev-image:
	OMA_DEV_UID=$$(id -u) OMA_DEV_GID=$$(id -g) OMA_CONSOLE_IMAGE=oma-console:dev-$$(id -u)-$$(id -g) bash oma/build.sh console-dev

# Start the full stack in the foreground with console source Watch.
dev-native: _dev-cli _dev-image
	exec python3 oma/dev-foreground.py "$(dev_cli)" dev "$$(pwd -P)/oma-console"

# Start the same supervised dev stack in the background, including Console Watch.
dev-background: _dev-cli _dev-image
	"$(dev_cli)" dev-start

# Stop the installed dev stack and remove its containers without deleting images or .oma data.
dev-clean: _dev-cli
	"$(dev_cli)" dev-clean

# Reconfigure the dev stack for this checkout.
reconfigure: _dev-cli
	"$(dev_cli)" reconfigure --dev

# Require an explicit standalone apply goal; never combine reset with other recipes.
ifneq ($(filter clean-docker,$(MAKECMDGOALS)),)
ifneq ($(origin MAKECMDGOALS):$(MAKECMDGOALS),default:clean-docker)
$(error Run 'make clean-docker' by itself, or 'make clean-docker-dry-run' to preview)
endif
endif

clean-docker:
ifeq ($(origin MAKECMDGOALS):$(MAKECMDGOALS),default:clean-docker)
	@bun oma/clean-docker.ts --apply
else
	@printf '%s\n' "Run 'make clean-docker' by itself, or 'make clean-docker-dry-run' to preview" >&2; exit 2
endif

clean-docker-dry-run:
	@bun oma/clean-docker.ts --dry-run

# Start only the console with live reload and data in OMA_CONSOLE_DATA (default: .oma/console-only).
dev-console:
	@mkdir -p -m 700 "$${OMA_CONSOLE_DATA:-.oma/console-only}"
	$(compose) -f oma-console/compose.dev.yaml up --build --watch
