# OMA source bundle

`skills/` contains reusable skill packages. This bundle does not ship campaign or agent templates.

- The OMA skills came from [openmarketing.agency at `a711fad9`](https://github.com/openmarketing-agency/openmarketing.agency/tree/a711fad9fb7dc70d6096d5b265f6aa07c86b1d23) under the original [license](LICENSE).
- [`skills/marketingskills/`](skills/marketingskills/) contains all 53 skills from [Corey Haines's marketingskills at `5b2b400e`](https://github.com/coreyhaines31/marketingskills/tree/5b2b400eec1e7e1cec76245a715d0b0d4fd2a9c1), including their package-local references, assets, scripts, and eval fixtures, under the upstream [MIT license](skills/marketingskills/LICENSE). For relative links to `tools/` in the skills, see [the upstream tools registry and guides](https://github.com/coreyhaines31/marketingskills/tree/5b2b400eec1e7e1cec76245a715d0b0d4fd2a9c1/tools). OMA does not bundle or configure those separate integration CLIs.
- [`skills/social-media-skills/`](skills/social-media-skills/) contains all 106 skill packages, including references and eval fixtures, from [Frank Heijdenrijk's Social Media Skills at `f28cef2b`](https://github.com/social-media-skills/skills/tree/f28cef2b7067ec64e79c9d85421c022c06659e03) under the upstream [MIT license](skills/social-media-skills/LICENSE). Bundling the skills does not install any tool mentioned in them or connect any social account.
- [`skills/seo/`](skills/seo/) contains SEO specialists, shared Python helpers, and audit references adapted for OMA. The collection retains the upstream [MIT license](skills/seo/LICENSE) and attribution from [Daniel Agrici's Claude SEO at `5d7d85ef`](https://github.com/AgriciDaniel/claude-seo/tree/5d7d85ef32ade08dd4265cb678af8357ca6e6098).

The shared coordination skill is `campaign-orchestration` in OMA Agent. The [Humanizer package](skills/writing/humanizer/README.md) supplies the editorial pass for campaign writers.

[`skills/analytics/`](skills/analytics/) contains the Analyst guides for GA4, Search Console, social media, and Composio. [`analytics-dataset`](skills/analytics/analytics-dataset/SKILL.md) documents the common observation format and save/read workflow. Setup adds missing packages to existing bundles without replacing local copies. The skills do not ship provider collectors.

Docker and the OMA POSIX source installer seed this skills bundle at `$HERMES_HOME/oma-bundle` when missing (`/opt/data/oma-bundle` in Docker and `./oma-agent-data/oma-bundle` for a fresh direct install). Setup and upgrades add a missing Humanizer at `skills/writing/humanizer` in the bundle. If `humanizer` is already present, including at the older `skills/write/humanizer` path, it stays in place and no duplicate is added. Campaign templates left on older volumes are ignored. For a manual checkout, run `python -m hermes_cli.oma_campaigns.standalone seed --install-dir .` from the repository root with the intended `HERMES_HOME`.

Setup also adds missing SEO packages to existing bundles and preserves existing copies, including copies under other categories. To add either of the other collections to an existing bundle, copy `skills/marketingskills/` or `skills/social-media-skills/` as a new directory under `$HERMES_HOME/oma-bundle/skills/`.

To find the SEO collection, search for `seo` with `skills_search` and look for the `seo` category. Open `seo/seo` with `skill_view` or load `seo/seo-site-audit` for a full audit. The optional helper runtime and provider connections are documented in the [SEO hub](skills/seo/seo/SKILL.md).

Use `oma-playbook` for strategy and `campaign-orchestration` for execution in place of `seo-plan` and `seo-flow`. Use `marketingskills/competitors`, `marketingskills/programmatic-seo`, and `marketingskills/schema` in place of `seo-competitor-pages`, `seo-programmatic`, and `seo-schema`. For existing installations, back up local bundle customizations, update the affected packages and saved role selections, and sync each affected campaign. The seed command preserves existing bundles.

`skills_search` finds profile and shared skills; `skill_view` loads a match. Installed profile copies take precedence. `oma-campaigns` designs new teams from the saved brand and playbook and provisions from the editable OMA records, not from the bundle.
