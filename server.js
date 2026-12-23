// Interview Copilot: local server.
// Serves the web UI, talks to the Claude API, keeps the live-session state that
// every connected device (laptop, phone, pop-out window) shares, and optionally
// relays call audio to Deepgram for transcription.

import express from "express";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import crypto from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { readFileSync, existsSync, createWriteStream, mkdirSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { WebSocketServer, WebSocket } from "ws";
import QRCode from "qrcode";
import * as P from "./src/prompts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(here, process.env.DATA_DIR || "data");
const PROFILE_PATH = path.join(DATA_DIR, "profile.json");

const PORT = Number(process.env.PORT ?? 3737);
// 127.0.0.1 keeps the app on this machine only. Set HOST=0.0.0.0 to reach it from your phone.
const HOST = process.env.HOST ?? "127.0.0.1";
const LAN = HOST !== "127.0.0.1" && HOST !== "localhost";
// TUNNEL=cloudflare gives the server a public https:// address (free Cloudflare quick
// tunnel), so a phone can use it from anywhere and is allowed to use its microphone.
const TUNNEL = (process.env.TUNNEL || "").toLowerCase();
const CLOUDFLARED = process.env.CLOUDFLARED_BIN || (existsSync("/opt/homebrew/bin/cloudflared") ? "/opt/homebrew/bin/cloudflared" : "cloudflared");
const MODEL = process.env.MODEL ?? "claude-opus-5-5";
const LIVE_MODEL = process.env.LIVE_MODEL ?? MODEL;
const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY ?? "";
// Free local transcription with whisper.cpp. Used for call audio when there is no Deepgram key.
const WHISPER_MODEL = path.resolve(here, process.env.WHISPER_MODEL || "models/ggml-base.en.bin");
const WHISPER_BIN = process.env.WHISPER_BIN || (existsSync("/opt/homebrew/bin/whisper-server") ? "/opt/homebrew/bin/whisper-server" : "whisper-server");
const WHISPER_PORT = Number(process.env.WHISPER_PORT ?? 8178);
const WHISPER_LANG = process.env.WHISPER_LANG || "auto";
// The app spends your API credits, so anything reachable over the network needs a token.
const ACCESS_TOKEN = process.env.ACCESS_TOKEN || (LAN || TUNNEL ? crypto.randomBytes(12).toString("base64url") : "");

const client = new Anthropic();

// ---------- helpers ----------

async function loadProfile() {
  try {
    return JSON.parse(await readFile(PROFILE_PATH, "utf8"));
  } catch {
    return {};
  }
}

async function saveProfile(profile) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(PROFILE_PATH, JSON.stringify(profile, null, 2));
}

function hasProfile(p) {
  return Boolean(p.cvText?.trim() || p.cvPdfBase64 || p.jd?.trim());
}

/** CV + job description as content blocks, with a cache breakpoint so repeated calls are cheap. */
function contextBlocks(profile) {
  const blocks = [];
  if (profile.cvPdfBase64) {
    blocks.push({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: profile.cvPdfBase64 },
      title: profile.cvPdfName || "Candidate CV",
    });
  }
  blocks.push({ type: "text", text: P.contextText(profile), cache_control: { type: "ephemeral" } });
  return blocks;
}

/** Server-side refusal fallback is only offered on some models (not Haiku). */
function fallbackParams(model) {
  return /^claude-(opus-5|fable-5|sonnet-5-5|mythos-5)/.test(model)
    ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }
    : {};
}

/**
 * Stream one Claude response. Calls onText(fullTextSoFar) as text arrives.
 * Resolves with the full text; rejects on API errors or a refusal.
 */
async function runClaude({ model = MODEL, system = P.SYSTEM, messages, effort = "medium", maxTokens = 16000, signal, onText }) {
  const stream = client.beta.messages.stream(
    { model, max_tokens: maxTokens, system, messages, output_config: { effort }, ...fallbackParams(model) },
    { signal },
  );
  let full = "";
  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      full += event.delta.text;
      onText?.(full);
    }
  }
  const final = await stream.finalMessage();
  if (final.stop_reason === "refusal") throw new Error("Claude declined this request.");
  if (final.stop_reason === "max_tokens") full += "\n\n_(cut off: response hit the length limit)_";
  return full;
}

/** Pipe a runClaude call into a Server-Sent Events response. */
async function sse(req, res, opts) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  let sent = 0;
  try {
    await runClaude({
      ...opts,
      signal: ac.signal,
      onText: (full) => {
        send("text", full.slice(sent));
        sent = full.length;
      },
    });
    send("done", {});
  } catch (err) {
    if (!ac.signal.aborted) send("error", errorMessage(err));
  }
  res.end();
}

function errorMessage(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Claude API key missing or invalid. Set ANTHROPIC_API_KEY in .env (or run `ant auth login`).";
  if (err instanceof Anthropic.RateLimitError) return "Rate limited by the Claude API. Wait a moment and retry.";
  if (err instanceof Anthropic.APIError) return `Claude API error ${err.status ?? ""}: ${err.message}`;
  return err?.message || String(err);
}

// ---------- HTTP app ----------

const app = express();
app.use(express.json({ limit: "25mb" }));

function tokenOk(token) {
  if (!ACCESS_TOKEN) return true;
  const a = Buffer.from(String(token ?? ""));
  const b = Buffer.from(ACCESS_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.use("/api", (req, res, next) => {
  if (tokenOk(req.get("x-access-token"))) return next();
  res.status(401).json({ error: "Missing or wrong access token. Open the link the server printed (it ends in ?t=...)." });
});

// no-cache: the browser re-checks each load, so it never shows an old version of the app.
app.use(express.static(path.join(here, "public"), { setHeaders: (res) => res.setHeader("Cache-Control", "no-cache") }));
app.use("/vendor/marked.esm.js", (req, res) => res.sendFile(path.join(here, "node_modules/marked/lib/marked.esm.js")));
app.use("/vendor/purify.es.mjs", (req, res) => res.sendFile(path.join(here, "node_modules/dompurify/dist/purify.es.mjs")));

app.get("/api/config", (req, res) => {
  res.json({ model: MODEL, liveModel: LIVE_MODEL, deepgram: Boolean(DEEPGRAM_API_KEY), whisper: whisper.ready, platform: process.platform, phoneUrl: phoneUrl() });
});

/** The best link for a phone: the public tunnel if running, else the Wi-Fi address. */
function phoneUrl() {
  const q = ACCESS_TOKEN ? `/?t=${encodeURIComponent(ACCESS_TOKEN)}#live` : "/#live";
  if (tunnel.url) return tunnel.url + q;
  if (!LAN) return "";
  if (useTls && PHONE_HOST) return `https://${PHONE_HOST}:${HTTPS_PORT}${q}`;
  const ip = Object.values(os.networkInterfaces()).flat().find((n) => n?.family === "IPv4" && !n.internal)?.address;
  return ip ? `http://${ip}:${PORT}${q}` : "";
}

app.get("/api/phone-qr", async (req, res) => {
  const url = phoneUrl();
  if (!url) return res.status(404).json({ error: "Phone access is off. Set TUNNEL=cloudflare (or HOST=0.0.0.0) in .env and restart." });
  const qr = (text) => QRCode.toString(text, { type: "svg", margin: 1, color: { dark: "#0f1115", light: "#ffffff" } });
  // With a local certificate, the phone first has to install and trust it.
  const caUrl = useTls && CA_FILE && !tunnel.url && PHONE_HOST ? `http://${PHONE_HOST}:${PORT}/ca.crt` : "";
  res.json({ url, secure: url.startsWith("https://"), svg: await qr(url), caUrl, caSvg: caUrl ? await qr(caUrl) : "" });
});

// "Open floating window": show the desktop overlay, starting it if it isn't running.
app.post("/api/overlay", (req, res) => {
  const overlays = [...liveClients].filter((ws) => ws.isOverlay && ws.readyState === WebSocket.OPEN);
  if (overlays.length) {
    for (const ws of overlays) ws.send(JSON.stringify({ type: "overlay-show" }));
    return res.json({ ok: true, started: false });
  }
  const child = spawn(process.execPath, [path.join(here, "desktop", "launch.cjs")], { cwd: here, detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  res.json({ ok: true, started: true });
});

// One utterance of 16 kHz mono WAV in, text out, via the local whisper-server.
app.post("/api/transcribe", express.raw({ type: "audio/wav", limit: "25mb" }), async (req, res) => {
  if (!whisper.ready) return res.status(503).json({ error: "Local Whisper isn't running. See README → Local Whisper." });
  try {
    const form = new FormData();
    form.append("file", new Blob([req.body], { type: "audio/wav" }), "utterance.wav");
    form.append("response_format", "json");
    form.append("temperature", "0.0");
    const lang = String(req.query.lang || "").slice(0, 5);
    if (lang) form.append("language", lang);
    const r = await fetch(`http://127.0.0.1:${WHISPER_PORT}/inference`, { method: "POST", body: form });
    if (!r.ok) throw new Error(`whisper-server ${r.status}`);
    const { text = "" } = await r.json();
    res.json({ text: cleanWhisper(text) });
  } catch (err) {
    res.status(502).json({ error: `Local transcription failed: ${err.message}` });
  }
});

/** Whisper invents "[BLANK_AUDIO]", "(music)" or "Thank you." on silence; drop those. */
function cleanWhisper(text) {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t || /^[\[(].*[\])]$/.test(t)) return "";
  if (/^(thank you\.?|thanks for watching!?|you|\.+)$/i.test(t)) return "";
  return t.replace(/\[[A-Z_ ]+\]/g, "").trim();
}

app.get("/api/profile", async (req, res) => {
  const { cvPdfBase64, ...rest } = await loadProfile();
  res.json({ ...rest, hasPdf: Boolean(cvPdfBase64) });
});

app.post("/api/profile", async (req, res) => {
  const current = await loadProfile();
  const { company, role, jd, cvText, notes, cvPdfBase64, cvPdfName, removePdf } = req.body ?? {};
  const next = { ...current, company, role, jd, cvText, notes };
  if (cvPdfBase64) Object.assign(next, { cvPdfBase64, cvPdfName });
  if (removePdf) {
    delete next.cvPdfBase64;
    delete next.cvPdfName;
  }
  await saveProfile(next);
  res.json({ ok: true });
});

async function requireProfile(res) {
  const profile = await loadProfile();
  if (!hasProfile(profile)) {
    res.status(400).json({ error: "Add your CV and the job description in Setup first." });
    return null;
  }
  return profile;
}

app.post("/api/prep", async (req, res) => {
  const profile = await requireProfile(res);
  if (!profile) return;
  await sse(req, res, {
    messages: [{ role: "user", content: [...contextBlocks(profile), { type: "text", text: P.PREP }] }],
    effort: "high",
    maxTokens: 32000,
  });
});

// Mock interview. turns: [{ role: "interviewer" | "candidate", text }]
app.post("/api/mock", async (req, res) => {
  const profile = await requireProfile(res);
  if (!profile) return;
  const { turns = [], settings = {}, phase = "next" } = req.body ?? {};
  const messages = [{ role: "user", content: [...contextBlocks(profile), { type: "text", text: P.mockInterviewer(settings) }] }];
  for (const t of turns) {
    if (!t?.text?.trim()) continue;
    messages.push({ role: t.role === "interviewer" ? "assistant" : "user", content: t.text });
  }
  if (phase === "feedback") {
    messages.push({ role: "user", content: P.MOCK_FEEDBACK });
  } else if (messages.at(-1).role === "assistant") {
    return res.status(400).json({ error: "Answer the current question before asking for the next one." });
  }
  await sse(req, res, {
    messages,
    effort: phase === "feedback" ? "medium" : "low",
    maxTokens: phase === "feedback" ? 16000 : 4000,
  });
});

app.post("/api/debrief", async (req, res) => {
  const profile = await requireProfile(res);
  if (!profile) return;
  const { transcript = "", notes = "" } = req.body ?? {};
  if (!transcript.trim() && !notes.trim()) return res.status(400).json({ error: "Paste a transcript or some notes first." });
  const body = `${P.DEBRIEF}\n\n# Transcript\n${transcript || "(none)"}\n\n# My notes\n${notes || "(none)"}`;
  await sse(req, res, {
    messages: [{ role: "user", content: [...contextBlocks(profile), { type: "text", text: body }] }],
    effort: "medium",
  });
});

// ---------- live session (shared by every device) ----------
// One feed of items shared by the laptop, the pop-out window and the phone:
//   kind "hint": an automatic answer to what the interviewer just asked
//   kind "chat": something the candidate typed to Claude, with Claude's answer

const live = {
  segments: [], // { id, speaker, text, at }
  items: [], // { id, kind, prompt, text, done, error, at }
  hintAbort: null, // only the newest hint matters; chats are never cancelled
};
const liveClients = new Set();

function broadcast(msg, except) {
  const data = JSON.stringify(msg);
  for (const ws of liveClients) if (ws !== except && ws.readyState === WebSocket.OPEN) ws.send(data);
}

function transcriptText(maxChars = 8000) {
  const text = live.segments.map((s) => `${s.speaker}: ${s.text}`).join("\n");
  return text.length > maxChars ? "…" + text.slice(-maxChars) : text;
}

function chatHistory(maxItems = 6) {
  return live.items
    .filter((i) => i.kind === "chat" && i.done && !i.error)
    .slice(-maxItems)
    .map((i) => `Candidate asked: ${i.prompt}\nYou answered: ${i.text}`)
    .join("\n\n");
}

// Hints are only shown when Claude decides the turn was a question. It replies
// with exactly NONE otherwise, and that card is never shown.
const NOT_A_QUESTION = /^\s*NONE\b/;

async function runLiveItem(kind, prompt) {
  const profile = await loadProfile();
  if (!hasProfile(profile)) {
    broadcast({ type: "notice", text: "Add your CV and the job description in Setup first." });
    return;
  }
  const ac = new AbortController();
  if (kind === "hint") {
    live.hintAbort?.abort();
    live.hintAbort = ac;
  }
  const item = { id: crypto.randomUUID(), kind, prompt, text: "", done: false, at: Date.now() };
  const instructions =
    kind === "hint"
      ? P.liveAssist({ transcript: transcriptText(), turn: prompt })
      : P.liveChat({ transcript: transcriptText(), history: chatHistory(), message: prompt });
  // Chats show up at once; hints only after Claude has started an actual answer.
  let shown = kind === "chat";
  const show = () => {
    if (!shown) {
      shown = true;
      live.items.push(item);
      if (live.items.length > 60) live.items.shift();
    }
    broadcast({ type: "item", item });
  };
  if (shown) show();

  let lastSent = 0;
  let skipped = false;
  try {
    await runClaude({
      model: LIVE_MODEL,
      system: P.SYSTEM + (kind === "hint" ? P.LIVE_SYSTEM_SUFFIX : P.CHAT_SYSTEM_SUFFIX),
      messages: [{ role: "user", content: [...contextBlocks(profile), { type: "text", text: instructions }] }],
      effort: "low",
      maxTokens: kind === "hint" ? 2000 : 8000,
      signal: ac.signal,
      onText: (full) => {
        item.text = full;
        if (!shown) {
          if (NOT_A_QUESTION.test(full)) {
            skipped = true;
            ac.abort(); // not a question: stop generating, show nothing
            return;
          }
          if (full.trim().length < 6) return; // too early to tell
        }
        const now = Date.now();
        if (!shown || now - lastSent > 80) {
          lastSent = now;
          show();
        }
      },
    });
  } catch (err) {
    if (!skipped) item.error = ac.signal.aborted ? "Skipped: a newer question came in." : errorMessage(err);
  }
  if (live.hintAbort === ac) live.hintAbort = null;
  if (skipped || NOT_A_QUESTION.test(item.text)) return;
  if (!shown && ac.signal.aborted) return; // superseded before it ever showed
  item.done = true;
  show();
}

function handleLive(ws) {
  liveClients.add(ws);
  ws.send(JSON.stringify({ type: "state", segments: live.segments, items: live.items }));
  ws.on("close", () => liveClients.delete(ws));
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.type) {
      case "segment": {
        const text = String(msg.text ?? "").trim().slice(0, 4000);
        if (!text) return;
        const seg = { id: crypto.randomUUID(), speaker: String(msg.speaker || "Room").slice(0, 40), text, at: Date.now() };
        live.segments.push(seg);
        if (live.segments.length > 2000) live.segments.shift();
        broadcast({ type: "segment", segment: seg });
        break;
      }
      case "interim":
        broadcast({ type: "interim", speaker: String(msg.speaker || "Room").slice(0, 40), text: String(msg.text ?? "").slice(0, 2000) }, ws);
        break;
      case "assist":
        runLiveItem("hint", String(msg.turn ?? "").trim().slice(0, 2000));
        break;
      case "ask": {
        const text = String(msg.text ?? "").trim().slice(0, 4000);
        if (text) runLiveItem("chat", text);
        break;
      }
      case "clear":
        live.hintAbort?.abort();
        live.segments = [];
        live.items = [];
        broadcast({ type: "state", segments: [], items: [] });
        break;
    }
  });
}

// ---------- Deepgram relay (optional, for call / tab audio) ----------

function handleTranscribe(ws, url) {
  if (!DEEPGRAM_API_KEY) {
    ws.send(JSON.stringify({ type: "error", message: "Set DEEPGRAM_API_KEY in .env to transcribe call audio." }));
    ws.close();
    return;
  }
  const lang = url.searchParams.get("lang") || "en";
  const params = new URLSearchParams({ model: "nova-3", language: lang, smart_format: "true", interim_results: "true", endpointing: "300" });
  const dg = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, { headers: { Authorization: `Token ${DEEPGRAM_API_KEY}` } });
  const queue = [];
  dg.on("open", () => {
    for (const chunk of queue) dg.send(chunk);
    queue.length = 0;
  });
  dg.on("message", (raw) => {
    try {
      const msg = JSON.parse(raw);
      const text = msg.channel?.alternatives?.[0]?.transcript;
      if (msg.type === "Results" && text) ws.send(JSON.stringify({ type: "transcript", text, isFinal: Boolean(msg.is_final) }));
    } catch {}
  });
  dg.on("error", (err) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: "error", message: `Deepgram: ${err.message}` })));
  dg.on("close", () => ws.close());
  ws.on("message", (chunk, isBinary) => {
    if (!isBinary) return;
    if (dg.readyState === WebSocket.OPEN) dg.send(chunk);
    else if (dg.readyState === WebSocket.CONNECTING) queue.push(chunk);
  });
  ws.on("close", () => {
    if (dg.readyState === WebSocket.OPEN) dg.send(JSON.stringify({ type: "CloseStream" }));
    else dg.terminate();
  });
}

// ---------- local Whisper (whisper.cpp) ----------

const whisper = { ready: false, proc: null };

function startWhisper() {
  if (process.env.WHISPER === "off") return;
  if (!existsSync(WHISPER_MODEL)) {
    console.log(`  Local Whisper is off: no model at ${path.relative(here, WHISPER_MODEL)} (see README → Local Whisper).`);
    return;
  }
  const args = ["-m", WHISPER_MODEL, "--host", "127.0.0.1", "--port", String(WHISPER_PORT), "-l", WHISPER_LANG, "-nt", "-t", String(Math.max(2, Math.min(8, os.cpus().length - 2)))];
  const proc = spawn(WHISPER_BIN, args, { stdio: ["ignore", "ignore", "pipe"] });
  whisper.proc = proc;
  let log = "";
  proc.stderr.on("data", (d) => (log = (log + d).slice(-2000)));
  proc.on("error", (err) => console.log(`  Local Whisper failed to start (${err.message}). Install it with: brew install whisper.cpp`));
  proc.on("exit", (code) => {
    if (whisper.ready || code) console.log(`  Local Whisper stopped (exit ${code}).${code ? "\n" + log.trim().split("\n").slice(-5).join("\n") : ""}`);
    whisper.ready = false;
  });
  // Poll until the model has loaded.
  const started = Date.now();
  const poll = setInterval(async () => {
    if (proc.exitCode !== null) return clearInterval(poll);
    try {
      await fetch(`http://127.0.0.1:${WHISPER_PORT}/`);
      clearInterval(poll);
      whisper.ready = true;
      console.log(`  Local Whisper ready (${path.basename(WHISPER_MODEL)}, loaded in ${((Date.now() - started) / 1000).toFixed(1)}s).`);
    } catch {}
  }, 500);
}

// ---------- Cloudflare quick tunnel (optional) ----------

const tunnel = { url: "", proc: null };

function startTunnel() {
  if (TUNNEL !== "cloudflare") return;
  mkdirSync(DATA_DIR, { recursive: true });
  const proc = spawn(CLOUDFLARED, ["tunnel", "--no-autoupdate", "--url", `http://localhost:${PORT}`], { stdio: ["ignore", "ignore", "pipe"] });
  tunnel.proc = proc;
  let buf = "";
  const log = createWriteStream(path.join(DATA_DIR, "tunnel.log"), { flags: "w" });
  proc.stderr.on("data", (d) => {
    log.write(d);
    if (/Registered tunnel connection/.test(d) && !tunnel.ready) {
      tunnel.ready = true;
      console.log("     Tunnel connected.");
    }
    buf = (buf + d).slice(-4000);
    const m = !tunnel.url && buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m) {
      tunnel.url = m[0];
      console.log(`  📱 Phone (anywhere, HTTPS): ${phoneUrl()}`);
      console.log("     Scan the QR code in Setup → Open on your phone. This address changes each restart.");
    }
  });
  proc.on("error", (err) => console.log(`  Tunnel failed to start (${err.message}). Install it with: brew install cloudflared`));
  proc.on("exit", (code) => {
    tunnel.url = "";
    if (code) console.log(`  Tunnel stopped (exit ${code}).`);
  });
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    whisper.proc?.kill();
    tunnel.proc?.kill();
    process.exit(0);
  });
}
process.on("exit", () => {
  whisper.proc?.kill();
  tunnel.proc?.kill();
});

// ---------- start ----------

// HTTPS for the phone (its browser only allows the microphone on https://).
// The computer keeps using plain http://localhost:PORT, so it needs no certificate
// trust of its own; the phone uses https://<name>.local:HTTPS_PORT.
const tlsKey = process.env.HTTPS_KEY;
const tlsCert = process.env.HTTPS_CERT;
const useTls = Boolean(tlsKey && tlsCert);
const HTTPS_PORT = Number(process.env.HTTPS_PORT ?? PORT + 1);
// The Mac's Bonjour name keeps working when its Wi-Fi IP address changes.
const PHONE_HOST = process.env.PHONE_HOST || localHostName();
// The local certificate authority the phone must trust once (mkcert's rootCA.pem).
const CA_FILE = process.env.HTTPS_CA || mkcertCa();

function localHostName() {
  if (process.platform !== "darwin") return "";
  try {
    return execFileSync("scutil", ["--get", "LocalHostName"]).toString().trim() + ".local";
  } catch {
    return "";
  }
}

function mkcertCa() {
  for (const bin of ["/opt/homebrew/bin/mkcert", "/usr/local/bin/mkcert", "mkcert"]) {
    try {
      const dir = execFileSync(bin, ["-CAROOT"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
      if (existsSync(path.join(dir, "rootCA.pem"))) return path.join(dir, "rootCA.pem");
    } catch {}
  }
  return "";
}

// The CA *certificate* (never its key) for the phone to install. It is public by nature.
app.get("/ca.crt", (req, res) => {
  if (!useTls || !CA_FILE) return res.status(404).send("No local certificate set up.");
  res.setHeader("Content-Type", "application/x-x509-ca-cert");
  res.setHeader("Content-Disposition", 'attachment; filename="interview-copilot-ca.crt"');
  res.sendFile(CA_FILE);
});

const servers = [{ server: http.createServer(app), port: PORT, scheme: "http" }];
if (useTls) {
  servers.push({ server: https.createServer({ key: readFileSync(tlsKey), cert: readFileSync(tlsCert) }, app), port: HTTPS_PORT, scheme: "https" });
}

const wss = new WebSocketServer({ noServer: true });
function onUpgrade(req, socket, head) {
  const url = new URL(req.url, "http://x");
  if (!tokenOk(url.searchParams.get("t"))) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  if (url.pathname === "/ws/live") {
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.isOverlay = url.searchParams.get("overlay") === "1";
      handleLive(ws);
    });
  } else if (url.pathname === "/ws/transcribe") wss.handleUpgrade(req, socket, head, (ws) => handleTranscribe(ws, url));
  else socket.destroy();
}

let listening = 0;
for (const { server, port } of servers) {
  server.on("upgrade", onUpgrade);
  server.listen(port, HOST, () => ++listening === servers.length && started());
}

function started() {
  const q = ACCESS_TOKEN ? `/?t=${ACCESS_TOKEN}` : "/";
  console.log(`\nInterview Copilot running (model ${MODEL}, live model ${LIVE_MODEL})`);
  console.log(`  This computer:  http://localhost:${PORT}${q}`);
  if (LAN) {
    if (useTls) {
      console.log(`  📱 Phone (same Wi-Fi, HTTPS): https://${PHONE_HOST || "<this-computer-ip>"}:${HTTPS_PORT}${q}`);
      if (CA_FILE) console.log(`     First time on the phone: install the certificate from http://${PHONE_HOST}:${PORT}/ca.crt (Setup shows a QR code).`);
    } else {
      for (const n of Object.values(os.networkInterfaces()).flat()) {
        if (n?.family === "IPv4" && !n.internal) console.log(`  Phone (same Wi-Fi): http://${n.address}:${PORT}${q}`);
      }
      if (TUNNEL !== "cloudflare") console.log("  Note: phone browsers only allow the microphone over HTTPS. See README → Phone.");
    }
  }
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    console.log("  ⚠ ANTHROPIC_API_KEY is empty in .env. AI features will fail until you add it and restart.");
  }
  console.log(DEEPGRAM_API_KEY ? "  Call audio: Deepgram" : "  Call audio: local Whisper (free)");
  startWhisper();
  startTunnel();
}
