"""Errors safe to report through the authenticated workspace API."""


class WorkspaceError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
