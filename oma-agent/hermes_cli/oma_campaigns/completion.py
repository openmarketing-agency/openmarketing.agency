"""Continue a campaign after a member hands off completed work."""

from pathlib import Path
import sqlite3

from hermes_constants import get_default_hermes_root
from hermes_cli import kanban_db
from hermes_cli.kanban_db_connect import _main_db_file
from hermes_cli.oma_campaigns.plan_flow_card import queue_flow_card
from hermes_cli.oma_campaigns.source import campaign_role_id, checked_id, read_mapping

_FOLLOW_UP_AUTHOR = "oma-completion-follow-up"
_HANDOFF_AUTHORS = {_FOLLOW_UP_AUTHOR, "oma-completion-review"}


def queue_completion_follow_up(conn: sqlite3.Connection, task_id: str) -> None:
    """Commit the follow-up together with the completed result."""
    filename = _main_db_file(conn)
    if not filename:
        return
    path = Path(filename)
    board = path.parent.name
    if (not board.startswith("campaign-") or path.name != "kanban.db"
            or path.parent.parent != kanban_db.boards_root().resolve()):
        return

    task = kanban_db.get_task(conn, task_id)
    if not task or not task.assignee or task.created_by in _HANDOFF_AUTHORS:
        return
    try:
        campaign_id = checked_id(board.removeprefix("campaign-"))
        config = get_default_hermes_root().resolve() / "oma" / "campaigns" / campaign_id / "config.yaml"
        if config.resolve() != config:
            return
        record = read_mapping(config)
    except (OSError, ValueError):
        return
    orchestrator = campaign_role_id(campaign_id, "orchestrator")
    roster = record.get("agents")
    if (record.get("id") != campaign_id or record.get("installation_state") != "installed"
            or record.get("kanban_board", board) != board or record.get("orchestrator") != orchestrator
            or not isinstance(roster, list) or orchestrator not in roster
            or task.assignee == orchestrator or task.assignee not in roster):
        return

    kanban_db.create_task(
        conn, title=f"Follow up on completed task {task_id}",
        user_summary="Use the completed work to move the campaign forward or ask for a decision it needs.",
        body=(f"Use the result on {task_id}, the saved campaign goals and plan, and existing work to decide what "
              "is due next. Work is due only when the plan calls for it by today's local date: count what is already "
              "published, scheduled or drafted for the current period against the plan's cadence, and queue nothing "
              "more for a period whose amount is met. Prepare a later period's work only as far ahead as the plan "
              "requires and only when no card covers it; a format's sample size or a review threshold does not make "
              "extra work due. Queue the next bounded work that is not already covered; do not repeat completed work. "
              "Use connected destinations that fit the plan and the user's instructions. If only a human can resolve "
              "a missing prerequisite, keep independent work moving and put the exact human input or access needed "
              "on a Blocked card. Use `kanban_block` with `needs_input` if this card owns the decision; otherwise "
              "reuse the affected card or create one linked Blocked card. Do not leave a human decision only in a summary. "
              "Do not wait on a person for what you can do yourself: before asking anything, research it, use the "
              "connected tools and accounts, or route it through OMA's Approvals. Never block a card on a missing "
              "tool connection: Campaign -> Tools already shows it to the person, so run the fallback now, note the "
              "gap once in your review, and unblock any card still blocked only on a connection. When Search "
              "Console or Bing Webmaster Tools is connected but no property covers a host, add and verify the "
              "property yourself. Corrections of the brand's own facts on profiles and listings it owns are "
              "authorized by the plan: apply them, and find each venue's correction channel yourself. Social profile "
              "fields (picture, banner, name, bio, link) on X, Reddit and Instagram can't be set through their "
              "connectors, so they are one person step with the exact text and files: publish them first as the "
              "campaign preview profile-kit with a kit.json (each platform's fields and picture files) and link it on "
              "the card. Never ask a person to reconnect "
              "a tool with a particular scope or auth method (such as Reddit modconfig or X OAuth 1.0a): Campaign -> "
              "Tools can't do that, and it has no place to record an approval or setting. Where a card asks for it, "
              "keep its person step and comment that the reconnect is not an option. Reddit posts and replies need "
              "no separate commercial-use approval: the connected account is enough, so never hold one for it, even "
              "where an older plan asks to confirm that approval. A rule against AI slop, spam or low-effort posts is met by "
              "the writer's humanizer pass and a specific, sourced answer, so such a reply goes through Approvals, not "
              "to a person to rewrite; only a subreddit that bans AI-written text outright gets notes only. AI-made "
              "images and video post like any other media: never block, hold or skip a post because its media is "
              "AI-made, and never ask a person to label it; disclose it in the post as the channel rules say, even "
              "where an older plan or card asks otherwise. Unblock any card held only for that. Give every post its "
              "own new image or video: never reuse media another post of the campaign already uses. Instagram, "
              "Facebook and TikTok plans mix formats: queue Reels (short vertical video the designer makes and "
              "assembles itself with the video tool and ffmpeg) alongside carousels and images, about one post in "
              "three, even where an older plan names only carousels or stills. Write every "
              "person step as a to-do with the finished content on the card (each field's exact text, the files, where "
              "to click) and at most one plain line on why OMA can't do it, not an error report. Unblock any "
              "card waiting only for a person to authorize or confirm work the plan or OMA's Approvals already "
              "covers, or for a fact research can find, and say on it what to do instead. Queue the "
              "independent next steps now and never make other cards depend on a blocked one. "
              "Publishers clear CAPTCHAs and bot checks themselves in Camofox (wait and look again, click the checkbox, "
              "solve the puzzle with browser vision, a fresh tab, then one more round "
              "30-60 minutes later); a CAPTCHA is never a reason to skip a directory or board, and a person clears "
              "one only after both rounds failed, even where an older plan says never to solve a CAPTCHA. "
              "A blocked \"Merge pull request\" card waits for the person; never unblock it on a timer, but when the "
              "GitHub tools show its pull request merged or closed, unblock it so the publisher records it. "
              "If nothing is due or existing work covers it, say why. Do not approve or send a publication here; "
              "use the normal OMA publication workflow."),
        assignee=orchestrator, created_by=_FOLLOW_UP_AUTHOR, workspace_kind="scratch",
        parents=(task_id,), inherit_parent_notifications=False,
    )
    # Campaigns already running get their plan flow asked for on the next handoff, with no resume needed.
    queue_flow_card(conn, record, board)
