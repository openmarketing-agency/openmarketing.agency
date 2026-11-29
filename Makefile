.PHONY: dev dev-native dev-console build-agent build-native-agent build-console
compose = docker compose --project-directory .

build-agent: build-native-agent

build-native-agent:
	bash oma/build-native-agent.sh "$${OMA_BUILD_VERSION:?Set OMA_BUILD_VERSION}" "$${OMA_BUILD_OUT:?Set OMA_BUILD_OUT}"

build-console:
	bash oma/build.sh console

dev: dev-native

dev-native:
	@test "$$(uname -s)" = Linux || { printf '%s\n' 'Full-stack development requires Linux systemd. For console only, use make dev-console.' >&2; exit 1; }
	OMA_CONSOLE_IMAGE=oma-console:dev bash oma/build.sh console-dev
	@source="$$(pwd -P)/oma-console"; oma="$${OMA_BIN:-$$(command -v oma)}"; case "$$oma" in /*) ;; *) printf '%s\n' 'Set OMA_BIN to the absolute path to oma.' >&2; exit 1;; esac; sudo "$$oma" dev "$$source"

dev-console:
	@mkdir -p -m 700 "$${OMA_CONSOLE_DATA:-.oma/console-only}"
	$(compose) -f oma-console/compose.dev.yaml up --build --watch
