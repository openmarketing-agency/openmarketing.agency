"""Keep Make and shutdown subprocesses out of the terminal's SIGINT group."""

import errno
import os
import select
import signal
import subprocess
import sys


def open_foreground_terminal():
    try:
        fd = os.open("/dev/tty", os.O_RDWR | os.O_NOCTTY)
    except OSError as error:
        if error.errno in (errno.ENXIO, errno.ENODEV, errno.ENOTTY):
            return None
        raise
    if os.tcgetpgrp(fd) == os.getpgrp():
        return fd
    os.close(fd)
    return None


def run(command):
    interrupted = False

    def request_stop(_signum, _frame):
        nonlocal interrupted
        interrupted = True

    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGHUP, request_stop)
    terminal = open_foreground_terminal()
    original_group = os.getpgrp()
    read_fd, ready_fd = os.pipe()
    try:
        if terminal is not None:
            # Keep Make in the shell's job group; this relay takes keyboard signals.
            signal.signal(signal.SIGTTOU, signal.SIG_IGN)
            # Suspending only the relay would strand the shell waiting for Make.
            signal.signal(signal.SIGTSTP, signal.SIG_IGN)
            os.setpgid(0, 0)
            os.tcsetpgrp(terminal, os.getpgrp())
        env = {**os.environ, "OMA_DEV_READY_FD": str(ready_fd)}
        child = subprocess.Popen(command, env=env, start_new_session=True, pass_fds=(ready_fd,))
        os.close(ready_fd)
        ready_fd = None
        ready = sent = announced = False
        while child.poll() is None:
            if interrupted and not announced:
                print("==> Shutting down OMA; waiting for the containers and Gateway to stop.", file=sys.stderr)
                announced = True
            if interrupted and ready and not sent:
                # Signal the CLI, never its Docker subprocesses. Do not resend.
                child.send_signal(signal.SIGINT)
                sent = True
            if read_fd is not None and select.select([read_fd], [], [], .05)[0]:
                ready = os.read(read_fd, 1) == b"1"
                os.close(read_fd)
                read_fd = None
            elif read_fd is None:
                try:
                    child.wait(timeout=.05)
                except subprocess.TimeoutExpired:
                    pass
        return child.returncode if child.returncode >= 0 else 128 - child.returncode
    finally:
        if ready_fd is not None:
            os.close(ready_fd)
        if read_fd is not None:
            os.close(read_fd)
        if terminal is not None:
            os.tcsetpgrp(terminal, original_group)
            os.close(terminal)


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
