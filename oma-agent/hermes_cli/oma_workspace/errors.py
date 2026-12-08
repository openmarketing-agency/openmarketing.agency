"""Errors safe to report through the authenticated workspace API."""


class WorkspaceError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def reply_with(handler, call) -> None:
    """Reply with ``call()``'s JSON result, mapping workspace and input errors to their status."""
    try:
        result = call()
    except WorkspaceError as error:
        handler.reply(error.status, {"message": str(error)})
    except (ValueError, RecursionError):
        handler.reply(400, {"message": "Invalid workspace request."})
    else:
        handler.reply(200, result)
