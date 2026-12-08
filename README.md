# Vast.ai Credit for OpenChamber

See your [Vast.ai](https://vast.ai) credit, the GPUs you're renting and how fast you're spending, right in [OpenChamber](https://github.com/openchamber/openchamber)'s Work Status panel, next to your other usage.

<p align="center">
  <img src="docs/screenshot.png" alt="The Vast.ai Credit section in OpenChamber's Work Status panel: $9.98 credit, 1 × RTX 3060 at $0.081/h, about 5 days of credit left, auto-top-up off" width="420">
</p>

## What it shows

| Line | Example | Meaning |
|---|---|---|
| Credit | `$9.98` | Your account's available credit |
| Updated | `Updated 4:11:56 PM` | When it was last read |
| GPUs | `1 × RTX 3060 · $0.081/h` | One line per running GPU model, with its hourly price. Stopped instances are counted on their own line |
| Burn rate | `$0.081/h total · ~5 d of credit` | What all running instances cost per hour together, and roughly how long your credit lasts at that rate |
| Auto-top-up | `Auto-top-up on` | Whether Vast.ai refills your credit automatically, with `+$25.00 below $10.00` added when you set your own amount and threshold |

Two small icons: the round arrows refresh now, and the box with an arrow opens your instances on the Vast.ai console.

It refreshes when you open the section, when you click the round arrows, and every minute while it's visible. It works on desktop, web and the OpenChamber phone app.

## Install

Requires OpenChamber **2.6.0 or newer** (tested on 2.8.0).

1. In OpenChamber, open **Settings → Extensions** and install from this Git URL:
   ```
   https://github.com/gabsoucy/openchamber-vastai-balance
   ```
   Approve the network access it asks for (only `https://console.vast.ai`).
2. Create an API key in the [Vast.ai console](https://cloud.vast.ai/manage-keys/) that can read your account, instances and payment-method status. Vast.ai's default full-access key was observed to work for all three reads.
3. In **Settings → Integrations → Vast.ai**, paste the key and connect.

The **Vast.ai Credit** section then shows up in Work Status. You can move or hide it from the section chooser there.

To update, use **Update** on the extension's card in Settings → Extensions when a new version is out.

## Privacy and safety

- **Read-only.** The extension only makes `GET` requests: your account (`/api/v0/users/current/`), your instances (`/api/v1/instances/`) and your payment methods (`/api/v0/users/<id>/payment-methods/`). Instances come in pages of up to 25, so many instances take one request per page, about a second apart. It can't rent, stop or change anything, and it doesn't touch billing settings.
- **Payment methods stay private.** The extension receives the payment-methods response but uses only each method's `is_primary` and `verified` flags for the auto-top-up line. It doesn't display, log, store or forward the other fields.
- **Your key stays in OpenChamber.** OpenChamber stores the key and attaches it to requests itself. The extension's page never sees it.
- **No tracking, no storage.** Nothing is saved or sent anywhere else, and nothing runs in the background. Requests stop while the section is collapsed or hidden.
- **If a read fails.** The top-up indicator needs payment-method access. If only the payment-methods read is refused with a 403 or otherwise fails, credit and rentals still work and only the auto-top-up line is hidden. If Vast.ai returns a 401 on any read, OpenChamber may disconnect the integration, so credit and rentals stop until you reconnect the key.

## Good to know

- **Credit, not balance.** The amount shown is Vast.ai's `credit` field, the money you can spend.
- **Time left is an estimate.** It assumes your current running instances keep running at the same price. Stopped instances can still cost a little for storage, which isn't counted.
- **Auto-top-up** follows the Vast.ai console: it's on when there's a verified primary payment method and billing hasn't failed, and off when there's no verified primary or billing has failed. Without your own threshold and amount, Vast.ai calculates them and the line just says on. If the status can't be read, the line is hidden rather than guessed.
- **Nothing shows while the section is collapsed.** OpenChamber currently unloads collapsed sections, so a collapsed summary has to wait for support in OpenChamber itself.
- If Vast.ai can't be reached, the last amount stays on screen marked **Stale**. A failed read never shows as $0 or as "no rentals".

## Development

Requires Node.js 24+ and npm.

```sh
npm ci
npm test          # unit tests
npm run typecheck
npm run build     # rebuilds status/main.js
```

The code is small: `src/account.ts` reads credit and auto-top-up, `src/rentals.ts` reads instances, `src/refresh.ts` handles refreshing, and `src/main.ts` draws the section (`status/index.html`). The built `status/main.js` is committed so that installing from Git needs no build step. Rebuild and commit it with any source change.

## License

[MIT](LICENSE) © 2026 Gabriel Soucy
