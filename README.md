# Interview Copilot

A local, open-source interview coach that runs on your own Claude API credits.
Give it your CV and the job description, and it helps you before, during and
after the interview.

| Tab | What it does |
|---|---|
| **Setup** | Upload your CV (PDF or text), paste the job description, add notes. Stored only in `data/profile.json` on your machine. |
| **Prep** | Generates a prep pack: JD-to-CV fit table with gaps flagged, a STAR story bank from your real experience, 12-15 likely questions with answer outlines, questions to ask them, a "tell me about yourself" draft and a cheat sheet. |
| **Mock** | Claude plays the interviewer for this exact role, by voice or text, with realistic follow-ups. Then it scores you (structure, relevance, specificity, concision) and tells you what to practise. |
| **Live** | Listens to the conversation, keeps a transcript, and when a question comes in shows a glanceable hint: what they're asking, which of your stories fits, three points to hit. Pops out into a floating always-on-top window, and syncs to your phone. |
| **Debrief** | From the transcript or your notes: how it went, answer-by-answer notes, follow-ups, a thank-you email draft and next-round prep. |

It never invents experience you don't have: every prompt is grounded in your CV,
and gaps are flagged rather than papered over.

## Use it honestly

The Live tab is a normal visible window. It does not try to hide from screen
sharing or proctoring, and it isn't meant to. Use it where AI assistance is
allowed or you've said you're using it, for recruiter screens and note-taking,
and as a rehearsal partner. Mock + Prep is where the real improvement comes from.

## Quick start

Requires Node 22+.

```bash
npm install
cp -n .env.example .env   # one time only; -n never overwrites an existing .env
# now open .env, add ANTHROPIC_API_KEY, save
npm start
```

Open the link it prints (http://localhost:3737), fill in **Setup**, and go.

## Live mode

- **🎤 Mic**: browser speech recognition (Chrome, Edge, Safari). Free. If you
  use speakers instead of headphones it hears both sides, labelled "Room".
- **🖥 Call audio**: captures the meeting tab's audio (Google Meet, Zoom web,
  Teams web), labelled "Interviewer". Transcribed for free on your Mac with
  local Whisper (below), or with [Deepgram](https://console.deepgram.com) if you
  set `DEEPGRAM_API_KEY`. In the share picker choose the meeting tab and tick
  **Share tab audio**. Desktop Chrome/Edge only. With both on, mic = "You" and
  call = "Interviewer".
- **Auto** (on by default): whenever the interviewer finishes speaking and it
  was a question, an answer appears by itself: a 2-4 sentence answer you can
  say, plus extra points. Statements and small talk are skipped. Nothing to
  click.
- **Chat**: type anything to Claude in the box at the bottom ("make that
  shorter", "write a one-line intro I can paste in chat", "what's a good
  question to ask them?"). It sees the transcript and your CV.
- **Copy**: every card has a Copy button. On auto answers it copies just the
  ready-to-say answer.
- **Space**: force an answer to whatever was just said.
- **⧉ Open floating window**: on a Mac, shows the desktop overlay (below),
  starting it if needed. On other systems it moves the copilot into Chrome/Edge's
  always-on-top pop-out window instead.

Live hints use `LIVE_MODEL` (defaults to `MODEL`) at low effort. Set
`LIVE_MODEL=claude-sonnet-5-5` or `claude-haiku-5-5` for faster, cheaper hints.

## Desktop overlay (floats over every app, hands-free)

A small window that stays on top of everything, including full-screen YouTube
or your meeting app, and fades when the mouse isn't over it.

```bash
npm run overlay
```

Or click **⧉ Open floating window** in the web app's Live tab: it brings the
overlay back if it's hidden, or starts it if it isn't running.

- **Hands-free:** it starts listening to your Mac's audio as soon as it opens
  (what you hear, i.e. the other side of the call; your own mic isn't
  included), transcribes it locally with Whisper, and when someone asks a
  question, a ready-to-say answer appears by itself. Non-questions are skipped.
  No buttons, no share picker.
- **First run:** macOS asks to allow **System Audio Recording**. Click Allow.
  It never asks for Screen Recording.
- It hears *all* audio, so a YouTube video counts too. Click **🎧 Listening**
  to pause, or untick **Auto**.
- **×** hides it (it keeps listening). **⌘⇧Space** shows/hides it and jumps into the chat box, from any app. Quit from **IC** in the menu bar.
- **⌘⇧A**: force an answer to whatever was just said.
- Drag it by the "Copilot" header; resize from the edges.
- **IC** in the menu bar: change how see-through it is, open the full app, quit.
- It uses the server if one is running, or starts one itself. Logs go to
  `data/overlay.log`.
- Settings in `.env`: `OVERLAY_OPACITY` (0.2-1, default 0.6),
  `OVERLAY_SHORTCUT`, `OVERLAY_ASSIST_SHORTCUT`.

macOS 14.2 or later. On first launch the script adds the audio permission
description to the local Electron app and re-signs it ad hoc; that's why it
launches through `open`. It is a normal window: it shows up if you share your
whole screen.

## Local Whisper (free call-audio transcription)

The server starts [whisper.cpp](https://github.com/ggml-org/whisper.cpp) for you
if it finds a model. One-time setup:

```bash
brew install whisper.cpp
mkdir -p models
curl -L -o models/ggml-base.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
```

Measured on an Apple Silicon Mac, per spoken sentence:

| Model | Speed | Notes |
|---|---|---|
| `ggml-base.en.bin` (140 MB, default) | ~0.25 s | English only |
| `ggml-large-v3-turbo-q5_0.bin` (550 MB) | ~2 s | More robust to accents and noise; ~100 languages incl. Bahasa Indonesia |

To use the bigger model, download it the same way and set
`WHISPER_MODEL=models/ggml-large-v3-turbo-q5_0.bin` in `.env`. The browser cuts
the audio into utterances (about 0.7 s of silence ends one), so text appears
shortly after the interviewer stops talking, not word by word.

## Phone (use it with just your phone)

Your computer runs the server (Claude key, Whisper); the phone does everything
else. Good for in-person interviews: the phone's microphone hears the room,
transcribes each sentence and, when you're asked a question, shows a
ready-to-say answer by itself. Your own answers are skipped.

Phone browsers only allow the microphone on `https://` pages, so the server
also serves HTTPS on `HTTPS_PORT` (default 3738) with a local certificate from
[mkcert](https://github.com/FiloSottile/mkcert). The computer itself keeps using
plain `http://localhost:3737`.

**Setup (once):**

```bash
brew install mkcert
mkdir -p certs
mkcert -key-file certs/key.pem -cert-file certs/cert.pem \
  "$(scutil --get LocalHostName).local" "$(ipconfig getifaddr en0)" localhost
```

In `.env` set `HOST=0.0.0.0`, a long random `ACCESS_TOKEN`,
`HTTPS_KEY=./certs/key.pem` and `HTTPS_CERT=./certs/cert.pem`, then `npm start`.

**On the phone**, using **Setup → 📱 Open on your phone** on the computer:

1. Scan the first QR code to install the certificate (once).
   - iPhone: open it in **Safari** → Allow → Settings → *Profile Downloaded* →
     Install → Settings → General → About → **Certificate Trust Settings** →
     turn on **mkcert …**.
   - Android: Settings → Security → Encryption & credentials → Install a
     certificate → **CA certificate**.
2. Scan the second QR code to open the app:
   `https://<your-mac>.local:3738/?t=…`. It uses the Mac's network name, so it
   keeps working when the Wi-Fi IP changes.
3. Open **Live** and tap **🎧 Listen**, allow the microphone. The screen stays on
   while listening (phones stop recording when locked). **Share → Add to Home
   Screen** makes it feel like an app.

Phone and computer must be on the same Wi-Fi. The access token protects your
API credits; don't share the link.

**Away from home:** `TUNNEL=cloudflare` (`brew install cloudflared`) is wired in
for a public `https://…trycloudflare.com` link, but at the time of writing
Cloudflare's free quick tunnels connected without ever publishing their address
(DNS answered "no such domain"), so it's left off. A Tailscale-style private
network is the more reliable route if you need it.

## Costs

Everything runs on your Claude API account. A prep pack is the most expensive
call; live hints are short. Your CV and the JD are sent with prompt caching so
repeated calls within a few minutes are much cheaper. On Opus/Sonnet 5.5 the
app opts into server-side refusal fallback (`fallbacks: "default"`), so a rare
declined request is retried on another model instead of failing.

## Privacy

- Server binds to `127.0.0.1` by default: nothing else on your network can reach it.
  `HOST=0.0.0.0` opens it to your Wi-Fi and `TUNNEL=cloudflare` to the internet;
  both require the access token on every request.
- Your profile lives in `data/` (git-ignored). Transcripts stay in memory until
  you clear them or stop the server.
- Data leaves your machine only when sent to the Claude API (and Deepgram, if
  you set a key). Local Whisper never leaves your Mac.

## Project layout

```
server.js         Express server, Claude calls, live-session hub, Deepgram relay
src/prompts.js    All prompt text, tune it here
public/           index.html, app.js, styles.css (no build step)
desktop/          overlay.cjs, the always-on-top Electron overlay
```

## License

MIT
