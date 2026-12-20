# g2-vi-en-realtime

Live Vietnamese → English translation for Even Realities G2 smart glasses.

Audio is captured by the glasses microphone, streamed continuously to OpenAI's realtime translation model through a Cloudflare Worker relay, and rendered as English text in the heads-up display as transcript fragments arrive. Every session also accumulates a timestamped bilingual transcript you can save afterwards.

Built because the G2's built-in Translate app doesn't support Vietnamese.

## Table of contents

- [How it works](#how-it-works)
- [The two repositories](#the-two-repositories)
- [Design notes](#design-notes)
- [Prerequisites](#prerequisites)
- [Setup](#setup)
  - [1. Deploy the relay](#1-deploy-the-relay)
  - [2. Configure this app](#2-configure-this-app)
  - [3. Run in development](#3-run-in-development)
  - [4. Package and install](#4-package-and-install)
- [Using the app](#using-the-app)
- [Project layout](#project-layout)
- [Configuration](#configuration)
- [Adapting to other languages](#adapting-to-other-languages)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Costs](#costs)
- [Credits](#credits)

## How it works

```
G2 microphone
    │  PCM s16le, 16 kHz, mono
    ▼
Even Realities app  (WebView on your phone — this repo's code runs here)
    │  resampled to 24 kHz, base64-encoded PCM16
    │  WebSocket
    ▼
Cloudflare Worker relay  (separate repo — holds the OpenAI API key)
    │  WebSocket
    ▼
OpenAI  gpt-realtime-translate  (/v1/realtime/translations)
    │  session.input_transcript.delta   → Vietnamese source
    │  session.output_transcript.delta  → English translation
    ▼
back down the same path → G2 display + session transcript
```

A "G2 app" is a lightweight web application running inside a WebView hosted by the Even Realities phone app. The glasses themselves have no network stack and no compute for this — they are a Bluetooth display and microphone. Your phone does the work, but you never have to look at it.

## The two repositories

This project is split across two repos because they deploy to entirely different places and share no code.

| Repo | What it is | Where it runs |
|---|---|---|
| `g2-vi-en-realtime` (this one) | The glasses app. Vite + TypeScript, packaged into an `.ehpk` bundle. | Installed on your phone via Even Hub |
| [`g2-relay`](https://github.com/carlmasters02/g2-relay) | A Cloudflare Worker that proxies WebSocket traffic to OpenAI. | Cloudflare's edge, free tier |


You need both. This app will not function without a deployed relay — it has no OpenAI credentials of its own, by design. Set up the relay first.

### Why a relay exists

Browsers cannot set custom headers on WebSocket connections, so the WebView cannot authenticate to OpenAI directly. OpenAI's documented browser path is WebRTC with a server-minted ephemeral client secret, but that assumes audio from `getUserMedia` — here the audio arrives from the Even SDK instead, so WebRTC's media-track model doesn't fit.

A relay solves both problems at once and brings a bonus: the OpenAI key lives in a Cloudflare secret rather than being compiled into the shipped bundle. Vite inlines every `VITE_*` variable at build time, so any key referenced from client code ends up as plaintext inside the distributed `.ehpk`.

## Design notes

The glasses deliver signed 16 kHz mono PCM. A streaming 3:2 interpolator uses a windowed sinc filter and 1.5 ms of lookahead. It combines BLE callbacks into 200 ms frames of 24 kHz PCM16 and sends the remainder on pause. Silence stays in the stream. No client voice detector cuts off syllables.

The client requests English, source transcription via `gpt-realtime-whisper` and optional noise reduction. It waits for `session.updated` confirming English before sending any buffered audio. The translation model detects the input language and translates directly from speech. Source transcription provides a useful comparison, but does not condition the translation.

The app accepts every transcript delta, including short replies, without guessing which words a speaker meant. The HUD keeps seven whole lines using G2 font metrics. A single writer coalesces pending changes while Bluetooth is busy. The phone keeps the full text.

See [the investigation and field checklist](VALIDATION.md) for measurements, reference implementations and limitations.

## Prerequisites

- Even Realities G2 glasses, paired and on current firmware
- Even Realities account, used consistently across the phone app and [hub.evenrealities.com](https://hub.evenrealities.com)
- Node.js 24 recommended for builds and tests
- OpenAI account at usage Tier 1 or higher. The free tier cannot access `gpt-realtime-translate` at all. Tier 1 allows 50 minutes of audio per minute; Tier 2 allows 200.
- Cloudflare account (free tier) for the relay
- A way for your phone to reach your dev server during development — see [Development networking](#development-networking)

## Setup

### 1. Deploy the relay

Follow the README in the `g2-relay` repo. In short:

```bash
git clone https://github.com/carlmasters02/g2-relay
cd g2-relay
npm install
npx wrangler login

openssl rand -hex 16          # save this — it's your RELAY_SECRET

npx wrangler secret put OPENAI_API_KEY    # your OpenAI key
npx wrangler secret put RELAY_SECRET      # the value you just generated
npx wrangler deploy
```

Note the deployed URL — something like `https://g2-relay.carlmasters1031.workers.dev`. You need both that hostname and the relay secret in the next step.

The relay repo includes an optional paid smoke test, `npm run smoke`. It sends 200 ms of silence and verifies session setup and finalization.

### 2. Configure this app

```bash
git clone https://github.com/carlmasters02/g2-vi-en-realtime
cd g2-vi-en-realtime
npm install
npm test
```

By default the phone prompts for your Worker's `RELAY_SECRET` on launch. Check **Remember on this phone** to save it after a successful connection and start automatically next time. Pause or wait for a connection error to use **Forget / change relay key**. To embed it for a private build, copy `.env.example` to `.env.local` and set `VITE_RELAY_SECRET`. This embeds the value in the bundle. Never enter an OpenAI API key in the client.

Then point the app and its manifest at your relay:

- `src/asr/stt.ts` — update the WebSocket hostname
- `app.json` — update the `network` permission whitelist to your relay hostname

The whitelist takes a bare hostname, no scheme:

```json
{
  "name": "network",
  "desc": "Stream audio to the translation relay.",
  "whitelist": ["g2-relay.carlmasters1031.workers.dev"]
}
```

`evenhub pack` rejects an app that reaches external hosts without declaring them, and it rejects an empty whitelist.

Also set a `package_id` unique to you. Keep the existing ID when updating the same private app.

### 3. Run in development

```bash
npm run dev
```

Then expose it to your phone and sideload:

```bash
npx evenhub qr --url http://<your-lan-ip>:5173
```

Scan in the Even Realities app: **Even Hub** tab → developer section → **Scan QR**.

If you can't find the developer section, force-quit the Even Realities app completely and reopen it. The section only appears after a restart following sign-in at [hub.evenrealities.com](https://hub.evenrealities.com).

A desktop simulator is also available for UI work without wearing the glasses:

```bash
npm run simulate
```

The simulator cannot exercise the real microphone, so it won't validate the audio path.

#### Development networking

QR sideloading requires your phone to reach your laptop directly. Three things commonly prevent that:

- **Firewall.** On Fedora, check which zone your interface is in — `firewall-cmd --get-active-zones`. If it's `drop`, opening the port on the default zone does nothing; you must target that zone specifically: `sudo firewall-cmd --zone=drop --add-port=5173/tcp`
- **AP isolation.** Many managed and apartment-provided networks block client-to-client traffic entirely. No firewall change helps.
- **Vite binding.** The template binds to all interfaces already; confirm the `Network:` line appears in the dev server output.

If direct LAN access is unavailable, tunnel instead:

```bash
cloudflared tunnel --url http://localhost:5173
npx evenhub qr --url https://<generated>.trycloudflare.com
```

`vite.config.ts` already allows `.trycloudflare.com` hosts. Without that entry Vite rejects the request with "Blocked request. This host is not allowed."

Note that a quick tunnel is publicly reachable by anyone who guesses the URL. It's ephemeral and randomly named, which is acceptable for a dev session, but don't leave one running unattended.

### 4. Package and install

```bash
npm run build
npx evenhub login
npx evenhub pack app.json dist -o vitranslate-rt.ehpk
```

Then upload at [hub.evenrealities.com/developer](https://hub.evenrealities.com/developer) → **Create Private App** (the button may read "Upload package").

Force-quit and reopen the phone app. Your app now appears in your library and runs with no laptop, dev server, or tunnel involved — the relay is always up on Cloudflare.

When shipping an update, bump `version` in `app.json` first; the hub may reject a duplicate version string.

## Using the app

Launch it from the Even Realities app menu with the glasses on.

| Action | Effect |
|---|---|
| Tap the temple | Pause / resume capture |
| Double-tap the temple | Exit (system confirmation dialog appears) |
| Save transcript (companion page) | Share sheet → clipboard → download, first that works |

**Pause before saving** to include the end of the conversation. Wait for Paused. This sends `session.close` and allows up to 15 seconds for final deltas. Force-quitting the WebView can lose pending text. Resume opens a new translation session while keeping the same transcript.

The default noise setting is Across the table (far-field, strength 0.5). When paused, choose Close speaker for a voice close to the mic or Off to compare against untreated audio. The phone also shows the detected source, which may contain other languages.

The glasses show a rolling window of translated English. The companion page — the app's view on your phone — shows the full session, a live entry count, and the save control. You never need to look at it during normal use; it exists for saving transcripts and surfacing errors.

The export groups nearby text in approximate ten-second blocks. The independent streams can land in adjacent blocks. Either line may be blank.

```
[00:14]
VI: Xin chào, tôi tên là Đức, năm nay tôi 22 tuổi.
EN: Hello, my name is Duc, I am 22 years old.
```

Timestamps are session-relative and accumulate past 59 minutes rather than rolling into hours — `[75:04]` is 75 minutes in.

In-progress text is included when saving. The app checkpoints to sessionStorage at most twice a second during capture and again on pause and shutdown. A reload in the same tab can recover it. Storage may be unavailable or full.

On saving: WebViews commonly block programmatic downloads, so the save button tries the Web Share API first (hands the file to your system share sheet), falls back to clipboard, and only then attempts a direct download.

## Project layout

| File | Purpose |
|---|---|
| `src/main.ts` | Bridge, mic, tap events and shutdown |
| `src/display.ts` | Rolling captions and serialized display writes |
| `src/asr/audio.ts` | PCM interpolation and 200 ms framing |
| `src/asr/stt.ts` | Session settings, WebSocket retries, buffering and drain |
| `src/asr/transcript.ts` | Timed blocks, persistence and export |
| `src/ui.ts` | Phone controls and bilingual display |
| `app.json` | Even Hub permissions and app version |

## Configuration

The hostname in `src/asr/stt.ts` must match the network whitelist in `app.json`. The old `VITE_STT_API_KEY` variable is obsolete. Source and translation events can share a timestamp, so never deduplicate by time. Wait for Listening before speaking. Capture begins after English output is confirmed. Reconnects retain the most recent five seconds of unsent audio and discard older frames. Frames already handed to a failed socket may be lost. A warning on the phone indicates possible gaps.

## Adapting to other languages

The source language is auto-detected, so nothing needs changing to translate from a different language into English.

To change the output, update the target and the acknowledgement check in `src/asr/stt.ts`, then revise the UI, export labels, and tests.

## Security

**No OpenAI key is present in this repo or in the built bundle.** It lives as a Cloudflare secret, accessible only to the Worker.

The phone keeps the relay key in memory unless you opt into Even Hub local storage. Treat that storage as plaintext. Only save on a trusted phone. A build with `VITE_RELAY_SECRET` exposes that value to anyone holding the package. Both paths send the key over WSS in the query string. Avoid logging connection URLs. Rotate a compromised key with `npx wrangler secret put RELAY_SECRET` in the relay repo and update any embedded builds.

Do not remove the secret gate from the Worker. A `workers.dev` URL is publicly reachable; without the gate, anyone who discovers it can stream audio billed to your account.

Set a spend limit on the OpenAI project backing this app, and use a project-scoped key rather than a default-project one.

`.gitignore` covers `.env*` (excluding `.env.example`), `dist/`, and `*.ehpk`. Verify with `git check-ignore -v .env.local` after cloning. Note that `git check-ignore -v` exits 0 for negated patterns too, so use `-q` or `git add --dry-run` when you want an unambiguous answer.

## Troubleshooting

**Connection or setup failure**

Check the relay secret, network, key permissions and Worker URL. Check the relay smoke test before changing the client. The old relay can pass the new session settings but still forwards synthesized audio. Deploy the updated Worker to save downlink traffic.

**Mic or display failure**

Check the companion page for errors. Verify the `g2-microphone` permission and Bluetooth connection. Eight seconds without PCM ends capture. The phone also warns on continuous all-zero input. Digital silence may be genuine silence.

**QR scans but the app never loads**
Network, not code. Test the URL in your phone's browser first: a timeout means firewall or AP isolation, a "Blocked request" message means Vite's `allowedHosts`.

**`evenhub pack` rejects the manifest**
Usually the `network` permission. The whitelist must be non-empty and entries are bare hostnames without a scheme.

**A single tap doesn't register**
`CLICK_EVENT` is 0, and protobuf omits zero-valued fields on the wire, so a tap arrives with `eventType` undefined. Resolve the default inside the envelope check, not on the envelope itself — otherwise every audio frame fires the tap handler.

**Save button does nothing**
Expected in some WebViews. The clipboard fallback should engage; if the button text changes to "Copied to clipboard", it worked.

## Known limitations

- **Requires network.** Audio is translated in the cloud. No connectivity, no translation.
- **Requires the phone.** The G2 has no independent network stack. The phone can stay in your pocket, but it must be present and paired.
- **Audio quality dominates accuracy.** A speaker near your face performs substantially better than a recording played across a room. The mic is 16 kHz mono and lossy over BLE; degraded input degrades output, and no amount of prompt or parameter tuning recovers detail that never arrived.
- **One session, one output language.**
- **The relay is a single point of failure.** If the Worker is down or misconfigured, the app cannot translate.
- **Transcripts are per-session** and not persisted across launches by design. Save before exiting if you want to keep one.

## Costs

At the [published translation price](https://developers.openai.com/api/docs/models/gpt-realtime-translate) of $0.034 per audio minute, 30 minutes costs $1.02 for translation. Check current pricing for optional source transcription and Worker usage. Silence is streamed while listening.

## Credits

Scaffolded from the official Even Realities `asr` template, which ships a provider-agnostic STT stub. This project replaces that stub with a streaming translation client.

Built on OpenAI's realtime translation API.
