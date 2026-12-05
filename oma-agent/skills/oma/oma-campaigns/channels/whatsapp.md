# WhatsApp: channel rules

Checked 2026-12-04.

## Who publishes
The publisher uses the campaign's authorized official connector and the account the user connected, whatever its name. New posts and replies follow the campaign's publication mode. Messages go only to people who opted in to hear from the brand on WhatsApp.

## Rules
- Get opt-in before the first message and honour opt-outs at once.
- Outside the 24-hour window, send only approved templates.

## Formats and media
- Text up to 4,096 characters, or one image, video or document with a caption of at most 1,024.

## When the platform says no
Kinds are explained in `references/social-publishing.md`.

| What happens | Kind | What to do |
|---|---|---|
| The 24-hour window has closed | not now | Send an approved template, or finish with `next_step: wait_for_message` |
| The template is rejected, paused or of low quality | content | Finish with `next_step: revise` |
| The person opted out | not allowed | Don't send |
| The daily limit on new conversations is reached | wait | `retry` the next day |

## Public questions
- WhatsApp is already private: answer price, stock and order questions fully there.

## Limits
- Marketing templates: at most 1 per person a week.

## What the review shows
Every review or approval request shows the message as it will appear in the chat, with its template header, body, buttons and any image. Publish it as one asset and attach the screenshot. Name it in the draft's `preview`.

## Sources to re-check
- WhatsApp Business messaging policy: https://business.whatsapp.com/policy
- WhatsApp Cloud API, templates: https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates
