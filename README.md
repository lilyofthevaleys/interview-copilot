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
- **Auto-answer** (on by default): whenever the interviewer finishes speaking,
  an answer appears by itself: what they're asking, a 2-4 sentence answer you
  can say, and extra points. Nothing to type. With mic only it reacts to things
  that sound like questions, since it can't tell voices apart.
- **Chat**: type anything to Claude in the box at the bottom ("make that
  shorter", "write a one-line intro I can paste in chat", "what's a good
  question to ask them?"). It sees the transcript and your CV.
- **Copy**: every card has a Copy button. On auto answers it copies just the
  ready-to-say answer.
- **⚡ Answer what they just asked** (or **Space**): trigger an answer by hand.
- **⧉ Pop out**: moves the whole copilot (answers, chat, copy) into a small
  floating window that stays on top of your other windows, so you never switch
  tabs. Chrome/Edge (Document Picture-in-Picture); other browsers get a normal
  small window. It is a normal visible window.

Live hints use `LIVE_MODEL` (defaults to `MODEL`) at low effort. Set
`LIVE_MODEL=claude-sonnet-5-5` or `claude-haiku-5-5` for faster, cheaper hints.

## Desktop overlay (floats over every app)

A small window that stays on top of everything, including full-screen YouTube
or your meeting app, and fades when the mouse isn't over it. It's the same
copilot panel: automatic answers from the live session plus a Claude chat box
with Copy buttons, so you never switch windows.

```bash
npm run overlay
```

- **⌘⇧Space**: show/hide it and jump into the chat box, from any app.
- **⌘⇧A**: answer what the interviewer just asked.
- Drag it by the "Copilot" header; resize from the edges.
- **IC** in the menu bar: change how see-through it is, open the full app, quit.
- It uses the server if one is running, or starts one itself. Listening to a
  call still runs in the browser tab (Live → Listen to call); answers show up
  in the overlay.
- Settings in `.env`: `OVERLAY_OPACITY` (0.2-1, default 0.6),
  `OVERLAY_SHORTCUT`, `OVERLAY_ASSIST_SHORTCUT`.

It is a normal window: it shows up if you share your whole screen.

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

## Phone

The live session is shared by every device connected to the server, so your
laptop can listen to the call while your phone shows the hints and has a big
Assist button.

1. In `.env` set `HOST=0.0.0.0` (optionally set a fixed `ACCESS_TOKEN`).
2. `npm start` prints a "Phone (same Wi-Fi)" link ending in `?t=...`. Open it on
   your phone. The token protects your API credits; don't share the link.
3. Add it to your home screen for a full-screen app feel.

**Phone microphone**: mobile browsers only allow the mic over HTTPS. Over plain
HTTP the phone works as a viewer and Assist remote, which is the recommended
setup. To use the phone's own mic, create a local certificate with
[mkcert](https://github.com/FiloSottile/mkcert):

```bash
brew install mkcert && mkcert -install
mkdir -p certs && mkcert -key-file certs/key.pem -cert-file certs/cert.pem <your-laptop-LAN-IP> localhost
```

then set `HTTPS_KEY=./certs/key.pem` and `HTTPS_CERT=./certs/cert.pem` in `.env`,
and install mkcert's root CA on the phone (see the mkcert README) so it trusts it.

## Costs

Everything runs on your Claude API account. A prep pack is the most expensive
call; live hints are short. Your CV and the JD are sent with prompt caching so
repeated calls within a few minutes are much cheaper. On Opus/Sonnet 5.5 the
app opts into server-side refusal fallback (`fallbacks: "default"`), so a rare
declined request is retried on another model instead of failing.

## Privacy

- Server binds to `127.0.0.1` by default: nothing else on your network can reach it.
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
