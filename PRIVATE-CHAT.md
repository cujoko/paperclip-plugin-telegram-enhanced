# Private Chat for Windows

This fork of [Enhanced](https://github.com/odience-network/paperclip-plugin-telegram-enhanced) is for one Paperclip company, one Board owner and one private Telegram chat. It requires a local credential helper. The upstream npm package does not include these changes.

## Behaviour

- On Windows, an optional local Codex handoff worker can provide advice on eligible question cards. When an enabled worker is installed in the Handoff directory alongside the Board module, new private questions include **Ask Codex**. The worker must support the local .ask and .ready file protocol. Without it, leave the feature disabled by omitting the enabled file.
- Requests contain IDs and a fingerprint. The worker fetches the pending question locally, checks the owner and returns a recommendation. The plugin verifies the original card and current interaction again before replying to the paired chat. Asking for advice does not submit a decision. A question that was answered or changed while waiting is skipped. Formal approvals remain in Paperclip. A .sending file indicates uncertain delivery and requires verification before any retry.

- When enabled, issue completion messages arrive silently. To hide them entirely, turn off `notifyOnIssueDone`. Questions and approval requests keep their usual notification settings.

- For agents in error, `/agents` separates the failed run, the current status of its issue and the agent's readiness. The local Board helper reads the latest run summary for up to 20 affected agents and returns only matching agent and issue IDs. The worker checks the issue through the plugin SDK. Missing details are omitted. Raw diagnostics stay local. The `questions-only` scope describes writes. The `readFailedRunIssueIds` flag indicates the additional read.

- At startup and every five minutes, the plugin checks the owner's active attention feed for missed questions. The helper returns only issue and interaction IDs. The worker rechecks each question and uses the same delivery record as live events. The next sync retries failed deliveries. Dismissed, archived and snoozed questions are excluded from recovery.
- Check `private-status.read` for the last scan time (`lastScan`, Unix milliseconds), candidate count (`scanPending`), previously delivered count (`scanSkipped`) and failures (`scanErrors`). These counters reset on worker restart.
- The mobile menu lists `/status`, `/issues` and `/agents` with short English labels. Type `/help` in the chat for instructions. A single-choice button submits immediately. For free text, reply directly to the question message. Plain chat messages do not create tasks or comments.
- Only pending `ask_user_questions` from agents addressed to the paired owner are eligible. The helper rechecks the owner, company, issue, interaction, question fingerprint and answers before submitting. Formal confirmations and approvals stay in Paperclip. Ordinary questions can include decisions about payments, releases or other actions. A separate filter withholds questions that may contain secrets or URLs. It can miss sensitive content or block harmless text.
- The worker disables custom HTTP steps, filters Telegram methods and recipients and rejects redirects. Notifications and files can still disclose work data to Telegram. Use a dedicated bot and stop any other pollers first.
- This code limits how Board is used. It cannot narrow the server-side permissions of a Board key or isolate code running as the same Windows account. Review updates and protect the helper, settings and installation directory against writes by untrusted users.

## Setup

Run `npm ci --ignore-scripts`, `npm run typecheck`, `npm test` and `npm run build`. Install the local package with its SDK dependencies, `package.json`, `LICENSE` and compiled `dist/*.js` files. The entry point is `dist/private-worker.js`. This fork does not require the upstream settings UI.

Create an **untracked** `private-settings.json` next to the installed package.json. Replace all example values.

```json
{
  "company": "00000000-0000-4000-8000-000000000001",
  "issuePrefix": "TEAM",
  "publicUrl": "https://paperclip.example.org",
  "bindingDir": "C:\\Example\\Private",
  "boardModule": "C:\\Example\\Private\\board.local.cjs"
}
```

- Use an origin without a trailing slash. The prefix must match the issue identifiers.
- Place `telegram.dpapi` in the binding directory. Its binary contents must be the Windows DPAPI CurrentUser encryption, without additional entropy, of UTF-8 JSON with string fields `chat` and `token`. Use a trusted local pairing tool. Never paste secrets into shell arguments or version control.
- Supply a trusted local CommonJS module exporting `owner` (Board user ID), `targets.company` (company ID) and an authenticated `async api(path, method = "GET", body)` returning parsed JSON. This deployment-specific adapter reads the key locally. It should use a fixed trusted Paperclip API origin including `/api`, refuse redirects and throw on non-success. Required calls are `GET /cli-auth/me`, `GET /companies/{uuid}/attention?view=mine&limit=100` (with optional `cursor`), `GET /issues/{uuid}/interactions` and `POST /issues/{uuid}/interactions/{uuid}/respond`. The plugin passes no credentials to the helper. It runs under the same Windows account with a minimal environment.
- Set `defaultChatId`, `allowedTelegramChatIds` and `allowedTelegramUserIds` to the same private chat ID (single value for the default and one-element string arrays for the allowlists). Set `telegramActorMappings` from chat ID to Board user ID and `userChatMappings` in reverse. Enable commands. Leave token references empty.
- Verify plugin health and check `board-access.read` for `configured: true` and `scope: "questions-only"`. Test with a disposable question before relying on notifications. To roll back, disable the plugin before reactivating a previous poller.
