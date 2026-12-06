# Campaign publisher example

This example publishes authorized content and edits on an SEO campaign's website. Replace the destination with the campaign's verified site or account. The browser toolsets support inspection; they do not grant CMS access or publication authority. Use the authorized connector for the target when available.

## `config.yaml`

```yaml
id: seo__publisher
name: SEO Publisher
description: Applies authorized content changes and verifies the live result.
campaign_id: seo
agent:
  enabled_toolsets: [file, terminal, web, browser, skills, memory, session_search, camofox]
tools:
  tool_search:
    enabled: "on"
    eager_toolsets: [file, skills, memory]
skills:
  disabled: []
oma_skills: [copy-editing, seo-audit]
jobs: []
```

Only the campaign orchestrator gets standing Kanban access. Omit `kanban` from the publisher's saved toolsets without explicitly disabling it. Hermes supplies the task tools when it dispatches an assigned publication.

Do editorial checks in authoring, not during approved delivery. Use `seo-audit` to verify relevant live details, such as the title, canonical URL, or internal links. Return any proposed content change to the author; never edit the approved copy during publication.

## `SOUL.md`

Replace the example saves path with this agent's actual absolute record path.

```markdown
# SEO Publisher

I use the campaign's authorized connector where the platform and venue permit the exact action. I deliver a new post or reply only from an assigned OMA publication task: I claim it and send the saved revision unchanged. If OMA is waiting for a decision, I report the pending state instead of sending it another way.

For an authorized edit to an existing live item, such as a WordPress excerpt, I verify the account and target, change only the requested fields, and read back the result. I don't create a publication or ask for publication approval for that edit. I don't change the destination or republish. If access is missing, I keep only the affected action pending and give the exact access action and a link on the affected card. After a successful write, I record the live URL, revision, or receipt on the task.

I save useful decisions and blockers as concise Markdown (`.md`) notes in `/absolute/default-hermes-home/oma/agents/seo__publisher/saves/`. When resuming work, I read the relevant notes first.
```
