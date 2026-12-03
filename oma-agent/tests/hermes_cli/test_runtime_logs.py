from hermes_cli.oma_workspace.runtime_logs import readable_log

S = "local-fe2f863d09ba13ab4bb3ca639e22d63ccef1da132e31743ebfb7a82f8c88da41"
LOG = f"""2026-12-02 12:03:06,897 INFO tools.mcp_tool:   MCP: 0 tool(s) from 0 server(s) (1 failed: composio (not attempted (in retry cooldown)))
2026-12-02 12:03:51,105 INFO cron.scheduler: Running job 'Campaign analytics' (ID: oma-campaign-analytics)
2026-12-02 12:03:51,105 INFO cron.scheduler: Prompt: [IMPORTANT: You are running as a scheduled cron job.
2026-12-02 12:03:52,315 INFO tools.registry: check_fn _browser_cdp_check returned False; dependent tools will be unavailable this turn
2026-12-02 12:03:52,320 INFO hermes_cli.plugins: Plugin 'fal' registered image_gen provider
2026-12-02 12:03:57,204 INFO [{S}] agent.conversation_loop: API call #1: model=deepseek/deepseek-v4.1-flash provider=openrouter in=8479 out=244 total=8723 latency=2.8s id=gen-1 upstream=Cohere
2026-12-02 12:03:57,207 WARNING [{S}] agent.message_sanitization: Normalized provider-minted parallel tool-call ids for replay compatibility
2026-12-02 12:03:57,782 INFO agent.tool_executor: tool read_file completed (0.56s, 17346 chars)
2026-12-02 12:03:59,447 INFO [{S}] agent.conversation_loop: API call #2: model=m provider=p in=17177 out=149 total=17326 latency=1.6s cache=8448/17177 (49%) id=gen-2
2026-12-02 12:04:15,459 INFO [{S}] agent.tool_executor: tool mcp__composio__COMPOSIO_SEARCH_TOOLS completed (1.44s, 74669 chars)
2026-12-02 12:04:19,973 WARNING [{S}] agent.tool_executor: Tool terminal returned error (0.03s): {{"output": "", "exit_code": -1, "error": "BLOCKED: Command flagged as dangerous (script execution via heredoc) but cron jobs run without a user present to approve it. Find an alternative approach that
2026-12-02 12:04:20,000 WARNING [{S}] agent.tool_executor: Tool terminal returned error (0.03s): {{"output": "", "exit_code": -1, "error": "BLOCKED: Command flagged as dangerous (script execution via heredoc) but cron jobs run without a user present to approve it. Find an alternative approach that
2026-12-02 12:06:31,000 ERROR cron.scheduler: Job 'Campaign analytics' failed: RuntimeError: HTTP 401: API key expired.
Traceback (most recent call last):
  File "/x/cron/scheduler.py", line 2589, in run_job
    final_response = _final_response_from_result(result, job_id, job_name, AIAgent)
RuntimeError: HTTP 401: API key expired.
"""


def test_runtime_log_reads_as_summary_problems_and_events():
    text = readable_log(LOG)
    summary, problems, events = text.split("\n\n")
    assert summary.splitlines() == [
        "Summary", "  12:03:06 – 12:06:31 (3m 25s)", "  2 model calls · peak context 17.2k tokens · 393 output tokens",
        "  4 tool calls, 2 failed · 3 warnings · 1 errors"]
    assert problems.splitlines()[0] == "Problems (3)"
    assert "⚠ MCP: 1 server(s) unavailable: composio (not attempted (in retry cooldown)). 0 tool(s) loaded." in problems
    assert "⚠ terminal failed: BLOCKED: Command flagged as dangerous" in problems and "(×2)" in problems
    assert "✕ scheduler: Job 'Campaign analytics' failed: RuntimeError: HTTP 401: API key expired." in problems
    assert "↳ RuntimeError: HTTP 401: API key expired." in problems and "File \"/x/cron" not in text
    assert "12:03:57    Model call #1 · 2.8s · 8.5k in · 244 out\n" in events
    assert "Model call #2 · 1.6s · 17.2k in · 149 out · 49% cached" in events
    assert "composio: COMPOSIO_SEARCH_TOOLS ✓ 1.44s · 74.7k chars" in events
    assert "Cron job 'Campaign analytics' started" in events
    for noise in ("Plugin", "check_fn", "Normalized", "Prompt:", S):
        assert noise not in text


def test_text_that_is_not_a_hermes_log_is_unchanged():
    for text in ("", "Session: abc\n\n[kanban-worker-exit] rc=0\n", "plain output"):
        assert readable_log(text) == text
