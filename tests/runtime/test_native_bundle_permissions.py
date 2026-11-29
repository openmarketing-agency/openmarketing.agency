"""A sealed release must seed mutable, private skill directories in the agent home."""
import tempfile
import unittest
from pathlib import Path

from hermes_cli.oma_campaigns.bundle import _seed_package, seed_bundle


class NativeBundlePermissionsTest(unittest.TestCase):
    def test_read_only_release_mode_does_not_leak_into_agent_state(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            home, template = root / 'home', root / 'template'
            home.mkdir()
            skill = template / 'skills' / 'example'
            skill.mkdir(parents=True)
            (skill / 'SKILL.md').write_text('fixture\n')
            tool = skill / 'helper.sh'
            tool.write_text('#!/bin/sh\n')
            tool.chmod(0o555)
            skill.chmod(0o555)
            skill.parent.chmod(0o555)
            try:
                seed_bundle(template, home)
                seeded = home / 'oma-bundle' / 'skills'
                self.assertEqual(seeded.stat().st_mode & 0o777, 0o700)
                self.assertEqual((seeded / 'example').stat().st_mode & 0o777, 0o700)
                role = seeded / 'oma' / 'example'
                _seed_package(skill, role)
                self.assertEqual(role.stat().st_mode & 0o777, 0o700)
                self.assertEqual((role / 'helper.sh').stat().st_mode & 0o777, 0o700)
                self.assertEqual(skill.stat().st_mode & 0o777, 0o555)
            finally:
                skill.parent.chmod(0o755)
                skill.chmod(0o755)
                for path in (home / 'oma-bundle', home / 'oma-bundle' / 'skills', home / 'oma-bundle' / 'skills' / 'example'):
                    if path.is_dir():
                        path.chmod(0o700)


if __name__ == '__main__':
    unittest.main()
