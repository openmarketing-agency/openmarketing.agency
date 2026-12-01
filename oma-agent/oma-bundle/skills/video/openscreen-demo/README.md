# OpenScreen demo

This package vendors `openscreen-demo` from [getopenscreen/openscreen](https://github.com/getopenscreen/openscreen/tree/c2471fd10a5d2c734535f90e629bf400469bd51f/plugin/skills/openscreen-demo) at commit `c2471fd10a5d2c734535f90e629bf400469bd51f`, unchanged, under its [MIT license](LICENSE.txt). OMA seeds it into the shared skill library under `video/openscreen-demo`.

Roles that record real product UI get it together with `openscreen-capture`. In OMA, OpenScreen runs as the `openscreen` catalog app and its tools reach the role through Workspace (`oma-openscreen`), so the role's `SOUL.md` tells it to record with the server's `capture` tool and to move files with `saveExport` and `uploadMedia`. Update both packages together, from the same upstream commit, and keep `oma/images/openscreen` on a matching OpenScreen release.
