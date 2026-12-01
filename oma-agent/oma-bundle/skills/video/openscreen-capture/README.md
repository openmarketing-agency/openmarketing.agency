# OpenScreen capture

This package vendors `openscreen-capture` from [getopenscreen/openscreen](https://github.com/getopenscreen/openscreen/tree/c2471fd10a5d2c734535f90e629bf400469bd51f/plugin/skills/openscreen-capture) at commit `c2471fd10a5d2c734535f90e629bf400469bd51f`, unchanged, under its [MIT license](LICENSE.txt). OMA seeds it into the shared skill library under `video/openscreen-capture`.

`scripts/capture.mjs` is also the script the `oma-openscreen` image runs for the `capture` tool: `oma/build.sh openscreen` copies it from here, so the skill and the image stay in step.
