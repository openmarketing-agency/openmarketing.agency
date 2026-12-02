"""Native Console's narrow, named Incidents chat surface."""
from contextlib import nullcontext

from hermes_cli.oma_maintenance_slot import enabled
from tools.hosted_tool_policy import restricted_tool_scope

_HTTP = {
    ("GET", "/v1/models"), ("POST", "/v1/runs"), ("GET", "/v1/runs/{run_id}"),
    ("GET", "/v1/runs/{run_id}/events"), ("POST", "/v1/runs/{run_id}/stop"),
    ("GET", "/api/sessions"), ("GET", "/api/sessions/{session_id}"),
    ("GET", "/api/sessions/{session_id}/messages"), ("GET", "/api/sessions/{session_id}/oma-activity"),
}


def maintenance_request(profile):
    return profile == "maintenance" and enabled()


def allowed_http_route(request):
    resource = request.match_info.route.resource
    prefix = "/p/{profile}"
    return resource is not None and (request.method, resource.canonical.removeprefix(prefix)) in _HTTP


def execution_scope(active):
    return restricted_tool_scope() if active else nullcontext()
