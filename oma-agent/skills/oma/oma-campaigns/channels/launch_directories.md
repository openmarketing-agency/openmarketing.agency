# Launch boards: channel rules

Checked 2026-12-09.

## Who launches
The publisher launches on the boards in the launch catalog (`hermes --run-module hermes_cli.oma_campaigns launches`) from approved `product-launch` publications: TinyLaunch, Toolfound and SaaS Page through their APIs, and LaunchOnIt, DevHunt and Peerlist in OMA's own browser. Follow the [product launch guide](../references/product-launches.md) for each board's fields, sign-in and delivery. Directories that list a product permanently are a different channel: see [directory listings](../references/directory-listings.md).

## Rules
- Free tiers only: never a paid tier, boost, ad or skip-the-queue option.
- Leave a board out when the product doesn't fit it (DevHunt takes developer tools only) and say why in the plan.
- Never ask for votes or comments. Clear every CAPTCHA yourself as [CAPTCHAs and bot checks](README.md#captchas-and-bot-checks) says (in Camofox: checkbox, puzzle, a fresh tab, CapSolver, then one more round later); a CAPTCHA is never a reason to skip a board, and a person clears one only when both rounds fail.
- Toolfound verifies ownership by email on the product's own domain.

## Limits
- One launch per board per campaign; OMA refuses a second draft.
- A product sent to Toolfound or SaaS Page as a directory listing is not sent again as a launch.

## Sources to re-check
- TinyLaunch: https://www.tinylaunch.com/
- Toolfound submission rules: https://toolfound.com/submit
- SaaS Page agents: https://saaspa.ge/agents
