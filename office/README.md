# Charlie AI Office — talking agent setup

The /office/ page is a separate static app; the existing portfolio homepage remains separate. This branch updates the chat client to match the deployed Supabase Edge Function and describes the existing voice setup.

## Current product

- Hologram avatar with idle and speaking states, audio-level animation, and a mouth-sync overlay.
- Typed chat and browser microphone input.
- English and Filipino/Tagalog language selection for speech recognition and voice output.
- Supabase email/password sign-in; public sign-up is not shown.
- Six selectable AI department profiles.
- Supabase stores messages and conversation history. n8n provides the language-model reply and optional text-to-speech.

Voice input depends on browser speech-recognition support and microphone permission. Text remains available when voice input is unavailable. The speaking response depends on the charlie-tts webhook returning usable audio.

## Existing backend contract

The deployed office-api Edge Function has three actions:

- overview: checks the n8n /healthz endpoint and returns recent delegation activity.
- history: returns up to 40 messages for the signed-in user's conversation.
- chat: calls the n8n AI webhook, optionally calls the voice webhook, and persists the exchange in public.office_messages.

The function verifies the Supabase access token and checks OFFICE_ALLOWED_USER_ID. It uses a server-side service key for its private database operations. It is not a general-purpose n8n proxy and does not expose workflow run controls.

The deployed function expects these n8n endpoints:

| Webhook path | Request | Expected response |
| --- | --- | --- |
| /webhook/charlie-chat | { "message": "<prompt>" } | A non-empty string in reply, output, text, or response |
| /webhook/charlie-tts | { "message": "<spoken reply>", "language": "en-US" or "fil-PH" } | { "audioBase64": "...", "audioMimeType": "audio/mpeg" } |

Verified in the n8n editor: both Charlie AI workflows are published. Their POST webhook paths are `/webhook/charlie-chat` and `/webhook/charlie-tts`, and each webhook uses a separate Header Auth credential. The Edge Function sends `x-office-secret`; the corresponding Header Auth names and secret values should remain configured in n8n. The health endpoint is verified, but no paid LLM or TTS execution was run.

## Configure Supabase Auth

1. In Supabase Authentication → URL Configuration, set the site URL to https://agoocharlie11-luffy.github.io.
2. Add https://agoocharlie11-luffy.github.io/my-portfolio/office/ as a redirect URL.
3. Disable public sign-ups and invite only approved users.
4. Keep email/password sign-in enabled.
5. Keep the public publishable key in office/config.js. Never add a Supabase secret/service key, database password, n8n API key, or webhook secret to this repository.

The application uses project ezhpmphbbunlspwkxmwa through office/config.js. Confirm the app is pointed at the intended project before publishing.

## Server-side secrets

The office-api Edge Function reads these values from its server environment:

- N8N_BASE_URL
- N8N_WEBHOOK_SECRET
- N8N_TTS_WEBHOOK_SECRET (optional; defaults to N8N_WEBHOOK_SECRET)
- OFFICE_ALLOWED_USER_ID
- SUPABASE_SECRET_KEYS (Supabase-provided JSON map; the function prefers its `default` secret key and falls back to the built-in `SUPABASE_SERVICE_ROLE_KEY`).

Supabase supplies the project URL and anonymous/publishable key to Edge Functions. Secret keys must remain in Supabase's server-side secret store; never copy their values into browser code or GitHub. The function uses Supabase's default secret-key map when present and otherwise uses the built-in legacy service-role key. No custom secret key needs to be added for this branch.

The deployed office-monitor function accepts authenticated monitoring posts from n8n and records them in public.workflow_monitoring. It is separate from the chat and TTS endpoints.

## Privacy and access

- GitHub Pages serves public static files. The sign-in screen gates app access but does not make source files private.
- The Supabase function independently validates the caller and allowlisted user ID.
- RLS is enabled for the office tables. The function performs private reads and writes using its server-side credential; do not add broad client-side table policies.
- n8n credentials and webhook secrets stay on the server.
- No workflow execution controls are exposed from the browser.

## Publish

The app URL is:

https://agoocharlie11-luffy.github.io/my-portfolio/office/

GitHub Pages publishes from the repository's main branch. Review this branch and verify the n8n chat and TTS endpoints before merging or publishing it.
