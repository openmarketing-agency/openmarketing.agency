"""Exercise the actual Make target with terminal-generated Ctrl+C."""

import errno
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import sys
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[2]
MAKE = shutil.which("make")


@unittest.skipUnless(MAKE and sys.platform in ("darwin", "linux"), "requires POSIX job control and Make")
class DevForegroundTests(unittest.TestCase):
    def test_repeated_terminal_interrupt_waits_for_container_and_gateway_shutdown(self):
        with tempfile.TemporaryDirectory(prefix="oma-dev-pty-") as directory:
            root = Path(directory)
            shutil.copy(ROOT / "Makefile", root)
            (root / "oma").symlink_to(ROOT / "oma", target_is_directory=True)
            executable = root / "oma-fixture"
            executable.write_text(f"#!{sys.executable}\n" + '''
import os, signal, time
from pathlib import Path

interrupts = 0

def stop(signum, frame):
    global interrupts
    interrupts += 1

signal.signal(signal.SIGINT, stop)
Path("fixture-pid").write_text(str(os.getpid()))
fd = os.environ.get("OMA_DEV_READY_FD")
if fd is not None:
    os.write(int(fd), b"1")
    os.close(int(fd))
print("fixture running", flush=True)
while not interrupts:
    time.sleep(.01)
print("fixture stopping", flush=True)
while not Path("allow-stop").exists():
    time.sleep(.01)
Path("containers-stopped").touch()
time.sleep(.2)
Path("gateway-stopped").touch()
Path("interrupts").write_text(str(interrupts))
''')
            executable.chmod(0o700)
            pid, terminal = pty.fork()
            if pid == 0:
                assert MAKE is not None
                os.chdir(root)
                os.environ["OMA_BIN"] = str(executable)
                os.execv(MAKE, [MAKE, "-o", "_dev-cli", "-o", "_dev-image", "dev"])
            output = bytearray()
            reaped = False

            def read_output(timeout):
                if select.select([terminal], [], [], timeout)[0]:
                    try:
                        output.extend(os.read(terminal, 8192))
                    except OSError as error:
                        if error.errno != errno.EIO:
                            raise

            def wait_text(text):
                deadline = time.monotonic() + 8
                while text not in output and time.monotonic() < deadline:
                    read_output(.05)
                self.assertIn(text, output)

            try:
                wait_text(b"fixture running")
                os.write(terminal, b"\x03")
                wait_text(b"fixture stopping")
                for _ in range(3):
                    os.write(terminal, b"\x03")
                    read_output(.1)
                done, status = os.waitpid(pid, os.WNOHANG)
                reaped = bool(done)
                self.assertFalse(done, f"make exited before shutdown: {status}: {bytes(output)!r}")
                self.assertFalse((root / "containers-stopped").exists())
                self.assertFalse((root / "gateway-stopped").exists())
                (root / "allow-stop").touch()
                deadline = time.monotonic() + 8
                while time.monotonic() < deadline:
                    read_output(.05)
                    done, status = os.waitpid(pid, os.WNOHANG)
                    if done:
                        reaped = True
                        break
                self.assertTrue(reaped, bytes(output))
                self.assertEqual(os.waitstatus_to_exitcode(status), 0, bytes(output))
                self.assertTrue((root / "containers-stopped").exists())
                self.assertTrue((root / "gateway-stopped").exists())
                self.assertEqual((root / "interrupts").read_text(), "1")
            finally:
                os.close(terminal)
                if not reaped:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    os.waitpid(pid, 0)
                fixture = root / "fixture-pid"
                if fixture.exists() and not (root / "gateway-stopped").exists():
                    try:
                        os.kill(int(fixture.read_text()), signal.SIGKILL)
                    except ProcessLookupError:
                        pass
