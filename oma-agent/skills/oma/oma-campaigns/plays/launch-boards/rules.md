# Free Launch Boards: rules

## What good looks like
The product goes live on each launch board that fits it, on a free launch day, with accurate copy and clean images. The person approves each launch draft once; OMA signs in, books the day, follows the launch and sends the launch page when it is live. Nothing is paid for, and nobody is asked for upvotes.

## Rhythm
1. Orchestrator: checks each board in the launch catalog (`hermes --run-module hermes_cli.oma_campaigns launches`) against the product and picks the ones that fit ([product launches](../../references/product-launches.md), Plan the launches).
2. Designer: makes the board's images and publishes them as a campaign preview, and for Product Hunt renders the launch film ([Product Hunt launch film](../../references/product-launches.md#product-hunt-launch-film)). Launch-writer: saves one `product-launch` draft per board with every field the board asks for, with the film's YouTube link as Product Hunt's `video_url`.
3. A person approves each launch in Approvals, in every campaign mode. That approval is the confirmation the board asks for.
4. Publisher: API boards run `launch-submit`; OMA books the free day and follows the launch. Browser boards (LaunchOnIt, DevHunt, Peerlist) need the publisher's `browser` toolset, added when the plan includes them.
5. Daily review: check `launch-list`, draft the next board once the previous launch is booked. Weekly: report each launch page's results.

## Craft
- Copy comes from verified brand facts and the saved voice: what the product does, for whom, and what is new. Nothing on the roadmap is presented as shipped.
- Each board gets its own fields and limits (tagline length, topics, categories); don't paste one blurb everywhere.
- Read each board's live options before drafting (Product Hunt topics through `get_launch_context` with `topic=`, never `get_categories` names; SaaS Page's and TinyLaunch's category lists): see [Research the board's live options first](../../references/product-launches.md#research-the-boards-live-options-first). Never guess a value the board picks from a list.
- Images come from the brand assets or the live product, at the sizes each board asks for.
- Product Hunt launches carry a short launch film of the real product. Product Hunt takes it as a YouTube link, so the film is uploaded to the brand's YouTube through OMA first. Without a connected YouTube channel, launch without the film and say so once in the review; never hold the launch for it.

## Definition of done
- One launch per board that fits, booked on a free day, with its launch page recorded.
- The person received each live launch page.
- The weekly report names visits, signups and new backlinks per launch page.

## Non-negotiables
- Free tiers only: never a paid tier, boost, ad or skip-the-queue option.
- Never ask for upvotes, never pay hunters, never use vote groups, never ask anyone to comment.
- One launch per board; OMA refuses a second draft for the same board.
- Clear every CAPTCHA yourself as [CAPTCHAs and bot checks](../../channels/README.md#captchas-and-bot-checks) says (in Camofox: checkbox, puzzle, a fresh tab, CapSolver, then one more round later); a CAPTCHA is never a reason to skip a board, and a person clears one from Approvals only when both rounds fail.
- Product Hunt needs a personal account with the maker's real name and photo, at least a week old.
- Hacker News is not a launch board here: Show HN is written and posted by the maker (`show-hn-launch`).

## Measuring
- Leading: launches booked, launch pages live.
- Lagging: signups and referring domains from launch pages.

## Failure modes
- Launching before anything can be tried.
- The same copy on every board.
- Launching on a board whose rules exclude the product.
