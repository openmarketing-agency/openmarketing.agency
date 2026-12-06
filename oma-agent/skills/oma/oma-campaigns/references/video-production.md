# Video Production

Load this reference when the plan includes a launch film, feature video, teaser, social clip, or recording of the actual product. Give one role the matching skills and specify its deliverable and handoff in `plans` and `SOUL.md`.

## Designed Film: Cinetic

- Add `cinetic` to the maker's `oma_skills` and give it `terminal`. Use a role that doesn't read untrusted content; feed it the saved brand, verified release, and approved copy.
- Instruct the role to load `cinetic` with `skill_view`, scaffold each film in scratch rather than the skill directory, and depict only shipped features. Hand the rendered MP4 and `CREDITS.md` to the publisher.
- Cinetic rendering needs Node 22+, ffmpeg 6+, Chromium, and network access for sounds, music, and logos. If those prerequisites or the Remotion license are unavailable, use another authorized renderer or deliver a storyboard, motion brief, or short static sequence. Name what you delivered and note Remotion's company license requirement for teams above three people before using it.

## Actual Product Recording: OpenScreen

- Add `openscreen-demo` and `openscreen-capture` to the maker's `oma_skills` and `openscreen` to campaign `integrations`. The OpenScreen catalog app needs an x86_64 host and a connection in **Campaign → Tools**. Workspace exposes it through the `oma-openscreen` MCP server. A role can use both OpenScreen and Cinetic for different outputs.
- Instruct the role to load `openscreen-demo` with `skill_view` and call `capture` on `oma-openscreen`, not `scripts/capture.mjs` or `startRecording`; the managed app has no screen.
- Record shipped features only, at a public or staging URL the app can reach (not host `localhost`), with secrets and personal data out of frame.
- Keep takes, projects, and exports under `/srv/oma-media/<agent-id>/` **inside the managed app**. Use 16:9 at 30 fps unless the destination needs vertical 9:16.
- Use `uploadMedia` to bring a voiceover or logo from `saves/` into OpenScreen. Call `saveExport` on the final MP4 or GIF and hand the copy in `saves/openscreen/` to the publisher. If OpenScreen is unavailable, use an authorized recorder or existing cleared footage. If capture isn't possible, make an annotated walkthrough from cleared screenshots or deliver a script and shot list. Don't present a mockup as live footage.

## Media Rights

Use assets cleared in the brand's `design/assets.md`. The `research/own/` and competitor swipe libraries are research only, even when they contain the brand's posts. Their media must not be published, edited, or supplied to a generator; use their findings and the brand's design guidance instead.
