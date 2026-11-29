.PHONY: dev production dev-console
compose = docker compose --project-directory .
dev_compose = $(compose) -f oma/compose.yaml -f oma/compose.dev.yaml

dev:
	bash oma/build.sh dev
	@running=$$($(dev_compose) ps --status running -q oma) && \
	if [ -n "$$running" ]; then \
		printf '%s\n' '==> Recent logs from the running OMA container'; \
		$(dev_compose) logs --tail 80 oma || printf '%s\n' '==> Could not replay previous logs; continuing with live logs' >&2; \
	fi
	$(dev_compose) up --pull never

production:
	bash oma/build.sh production
	$(compose) -f oma/compose.yaml up --pull never --detach --wait

dev-console:
	@mkdir -p -m 700 "$${OMA_CONSOLE_DATA:-.oma/console-only}"
	$(compose) -f oma-console/compose.dev.yaml up --build --watch
