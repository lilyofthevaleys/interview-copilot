import { marked } from "/vendor/marked.esm.js";
import DOMPurify from "/vendor/purify.es.mjs";

// ---------- basics ----------

const $ = (id) => document.getElementById(id);
const md = (text) => DOMPurify.sanitize(marked.parse(text || ""));

// Access token: the server prints a link ending in ?t=...; remember it, then tidy the URL.
const params = new URLSearchParams(location.search);
if (params.get("t")) {
  localStorage.setItem("copilot.token", params.get("t"));
  params.delete("t");
  history.replaceState(null, "", location.pathname + (params.size ? `?${params}` : "") + location.hash);
}
const TOKEN = localStorage.getItem("copilot.token") || "";
const FLOAT = params.get("view") === "float";
const OVERLAY = params.get("overlay") === "1"; // inside the desktop overlay app

function toast(text, isError = false) {
  const el = $("toast");
  el.textContent = text;
  el.className = "toast" + (isError ? " error" : "");
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), isError ? 6000 : 2500);
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "x-access-token": TOKEN },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

/** POST and read a Server-Sent Events stream. onText gets the full text so far. */
async function stream(path, body, onText, signal) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-access-token": TOKEN },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(json.error || res.statusText);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let full = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = "message";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      const payload = data ? JSON.parse(data) : null;
      if (event === "text") {
        full += payload;
        onText(full);
      } else if (event === "error") throw new Error(payload);
    }
  }
  return full;
}

/** Render a streaming markdown response into an element. */
async function streamInto(el, path, body) {
  el.classList.add("streaming");
  el.innerHTML = "";
  try {
    return await stream(path, body, (full) => (el.innerHTML = md(full)));
  } catch (err) {
    toast(err.message, true);
    throw err;
  } finally {
    el.classList.remove("streaming");
  }
}

// ---------- speech recognition (browser) ----------

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function recognizer(onResult) {
  if (!SR) return null;
  const r = new SR();
  r.continuous = true;
  r.interimResults = true;
  let active = false;
  r.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      onResult(e.results[i][0].transcript, e.results[i].isFinal);
    }
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      active = false;
      toast(window.isSecureContext ? "Microphone permission was denied." : "The microphone needs HTTPS on this device. See README → Phone.", true);
    }
  };
  // Chrome stops listening after a pause; keep it going while active.
  r.onend = () => active && setTimeout(() => active && r.start(), 150);
  return {
    get active() {
      return active;
    },
    start() {
      r.lang = $("lang").value;
      active = true;
      r.start();
    },
    stop() {
      active = false;
      r.stop();
    },
  };
}

// ---------- tabs ----------

const TABS = ["setup", "prep", "mock", "live", "debrief"];
function showTab(name) {
  if (!TABS.includes(name)) name = "setup";
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((s) => s.classList.toggle("active", s.id === `tab-${name}`));
  if (location.hash !== `#${name}`) history.replaceState(null, "", `#${name}`);
}
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

// ---------- setup ----------

let pendingPdf = null;

async function loadSetup() {
  try {
    const [profile, config] = await Promise.all([api("/api/profile"), api("/api/config")]);
    for (const k of ["company", "role", "jd", "cvText", "notes"]) $(k).value = profile[k] || "";
    $("lang").value = localStorage.getItem("copilot.lang") || "en-US";
    $("pdfStatus").textContent = profile.hasPdf ? `PDF on file: ${profile.cvPdfName || "CV.pdf"}` : "";
    $("removePdf").hidden = !profile.hasPdf;
    $("configInfo").textContent =
      `Model: ${config.model}` + (config.liveModel !== config.model ? ` (live: ${config.liveModel})` : "") +
      ` · Call audio: ${config.deepgram ? "Deepgram" : config.whisper ? "local Whisper (free)" : "local Whisper loading or not installed"}`;
    window.copilotConfig = config;
    return profile;
  } catch (err) {
    toast(err.message, true);
  }
}

// "📱 Open on your phone": QR code of the phone link (tunnel or Wi-Fi), on the computer only.
async function loadPhoneCard(tries = 12) {
  if (IS_MOBILE) return;
  try {
    const { url, secure, svg, caUrl, caSvg } = await api("/api/phone-qr");
    $("phoneQr").innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true } });
    $("caStep").hidden = !caUrl;
    $("appStepLabel").hidden = !caUrl;
    if (caUrl) {
      $("caQr").innerHTML = DOMPurify.sanitize(caSvg, { USE_PROFILES: { svg: true } });
      $("caLink").textContent = caUrl;
      $("caLink").href = caUrl;
    }
    $("phoneLink").textContent = url;
    $("phoneLink").href = url;
    $("phoneNote").textContent = !secure
      ? "Same Wi-Fi only, and phone browsers block the microphone on http://. See README → Phone for the https:// setup."
      : caUrl
        ? "Phone and computer must be on the same Wi-Fi. The link stays the same."
        : "Works on Wi-Fi or mobile data. The link changes each time the server restarts.";
    $("phoneCard").hidden = false;
  } catch {
    if (tries > 0) setTimeout(() => loadPhoneCard(tries - 1), 5000); // the tunnel takes a few seconds
  }
}

$("cvFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = reject;
      fr.readAsDataURL(file);
    });
    pendingPdf = { cvPdfBase64: String(dataUrl).split(",")[1], cvPdfName: file.name };
    $("pdfStatus").textContent = `${file.name} (click Save)`;
  } else {
    $("cvText").value = await file.text();
  }
});

$("removePdf").addEventListener("click", async () => {
  await api("/api/profile", { ...profileFromForm(), removePdf: true });
  toast("PDF removed");
  loadSetup();
});

function profileFromForm() {
  return Object.fromEntries(["company", "role", "jd", "cvText", "notes"].map((k) => [k, $(k).value]));
}

$("saveProfile").addEventListener("click", async () => {
  try {
    await api("/api/profile", { ...profileFromForm(), ...(pendingPdf || {}) });
    pendingPdf = null;
    localStorage.setItem("copilot.lang", $("lang").value);
    toast("Saved");
    loadSetup();
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- prep ----------

$("runPrep").addEventListener("click", async () => {
  $("runPrep").disabled = true;
  try {
    const text = await streamInto($("prepOut"), "/api/prep", {});
    localStorage.setItem("copilot.prep", text);
  } catch {}
  $("runPrep").disabled = false;
});
$("copyPrep").addEventListener("click", async () => {
  await navigator.clipboard.writeText(localStorage.getItem("copilot.prep") || "");
  toast("Copied as Markdown");
});
if (localStorage.getItem("copilot.prep")) $("prepOut").innerHTML = md(localStorage.getItem("copilot.prep"));

// ---------- mock interview ----------

const mock = { turns: [], busy: false, ended: false };
const mockRec = recognizer((text, isFinal) => {
  if (!isFinal) return;
  const ta = $("mockAnswer");
  ta.value = (ta.value ? ta.value.trimEnd() + " " : "") + text.trim();
});

function renderMock() {
  const log = $("mockLog");
  log.innerHTML = "";
  for (const t of mock.turns) {
    const div = document.createElement("div");
    div.className = `msg ${t.role}`;
    div.textContent = t.text.replace("[END]", "").trim();
    log.appendChild(div);
  }
  const started = mock.turns.length > 0;
  $("mockStart").textContent = started ? "Restart" : "Start interview";
  $("mockSend").disabled = !started || mock.busy || mock.ended;
  $("mockMic").disabled = !started || mock.busy || mock.ended || !mockRec;
  $("mockFinish").disabled = !started || mock.busy;
  log.lastElementChild?.scrollIntoView({ block: "nearest" });
}

function speak(text) {
  if (!$("mockVoice").checked || !window.speechSynthesis) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace("[END]", ""));
  u.lang = $("lang").value;
  speechSynthesis.speak(u);
}

async function nextQuestion() {
  mock.busy = true;
  const turn = { role: "interviewer", text: "…" };
  mock.turns.push(turn);
  renderMock();
  const bubble = $("mockLog").lastElementChild;
  try {
    const settings = { style: $("mockStyle").value, questions: $("mockCount").value };
    const text = await stream("/api/mock", { turns: mock.turns.slice(0, -1), settings }, (full) => {
      bubble.textContent = full.replace("[END]", "");
    });
    turn.text = text;
    mock.ended = text.includes("[END]");
    speak(text);
    if (mock.ended) toast("Interview finished. Get your feedback.");
  } catch (err) {
    mock.turns.pop();
    toast(err.message, true);
  }
  mock.busy = false;
  localStorage.setItem("copilot.mock", JSON.stringify(mock.turns));
  renderMock();
}

$("mockStart").addEventListener("click", () => {
  mock.turns = [];
  mock.ended = false;
  $("mockFeedback").innerHTML = "";
  nextQuestion();
});

$("mockMic").addEventListener("click", () => {
  if (!mockRec) return;
  if (mockRec.active) mockRec.stop();
  else {
    speechSynthesis?.cancel();
    mockRec.start();
  }
  $("mockMic").classList.toggle("on", mockRec.active);
  $("mockMic").textContent = mockRec.active ? "⏹ Stop mic" : "🎤 Answer by voice";
});

$("mockSend").addEventListener("click", () => {
  const text = $("mockAnswer").value.trim();
  if (!text) return toast("Answer first (type or use the mic).");
  if (mockRec?.active) $("mockMic").click();
  mock.turns.push({ role: "candidate", text });
  $("mockAnswer").value = "";
  nextQuestion();
});

$("mockFinish").addEventListener("click", async () => {
  if (mockRec?.active) $("mockMic").click();
  speechSynthesis?.cancel();
  const pending = $("mockAnswer").value.trim();
  if (pending) {
    mock.turns.push({ role: "candidate", text: pending });
    $("mockAnswer").value = "";
  }
  mock.ended = true;
  mock.busy = true;
  renderMock();
  try {
    await streamInto($("mockFeedback"), "/api/mock", { turns: mock.turns, phase: "feedback" });
    $("mockFeedback").scrollIntoView({ behavior: "smooth" });
  } catch {}
  mock.busy = false;
  localStorage.setItem("copilot.mock", JSON.stringify(mock.turns));
  renderMock();
});

// ---------- live copilot ----------

// Cached because the copilot panel can move into the pop-out window's document.
const copilotEl = $("copilot");
const feedEl = $("feed");
const askInput = $("askInput");
const liveConn = $("liveConn");
const listenBtn = $("listenBtn");
const nowEl = $("nowHearing");
const autoBox = $("liveAuto");

const live = { ws: null, segments: [], items: new Map(), order: [], interim: {} };
let callCapture = null; // { engine, stop() }
let autoTimer = null;
let theirTurn = ""; // what the interviewer has said since the last automatic answer

function liveSend(msg) {
  if (live.ws?.readyState === WebSocket.OPEN) live.ws.send(JSON.stringify(msg));
  else toast("Not connected to the copilot server.", true);
}

function connectLive() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}/ws/live?t=${encodeURIComponent(TOKEN)}${OVERLAY ? "&overlay=1" : ""}`);
  live.ws = ws;
  ws.onopen = () => liveConn.classList.add("ok");
  ws.onclose = () => {
    liveConn.classList.remove("ok");
    setTimeout(connectLive, 1500);
  };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "state") {
      live.segments = msg.segments;
      live.items = new Map(msg.items.map((i) => [i.id, i]));
      live.order = msg.items.map((i) => i.id);
      live.interim = {};
      renderTranscript();
      renderFeed(true);
    } else if (msg.type === "segment") {
      live.segments.push(msg.segment);
      delete live.interim[msg.segment.speaker];
      renderTranscript();
    } else if (msg.type === "interim") {
      live.interim[msg.speaker] = msg.text;
      renderTranscript();
    } else if (msg.type === "item") {
      const isNew = !live.items.has(msg.item.id);
      if (isNew) live.order.push(msg.item.id);
      live.items.set(msg.item.id, msg.item);
      renderFeed(isNew);
    } else if (msg.type === "notice") {
      if (FLOAT) showError(msg.text);
      else toast(msg.text, true);
    } else if (msg.type === "overlay-show") window.copilotOverlay?.show();
  };
}

function renderTranscript() {
  const el = $("transcript");
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  el.innerHTML = "";
  for (const s of live.segments.slice(-300)) el.appendChild(segEl(s.speaker, s.text));
  for (const [speaker, text] of Object.entries(live.interim)) if (text) el.appendChild(segEl(speaker, text, true));
  if (nearBottom) el.scrollTop = el.scrollHeight;
  // One-line "now hearing" strip in the copilot panel (and the overlay).
  const interim = live.interim.Interviewer || live.interim.Room;
  const last = [...live.segments].reverse().find((s) => s.speaker !== "You");
  const line = interim || last?.text || "";
  nowEl.hidden = !line;
  nowEl.innerHTML = "";
  if (line) {
    const b = nowEl.ownerDocument.createElement("b");
    b.textContent = interim ? "● " : "";
    nowEl.append(b, nowEl.ownerDocument.createTextNode(line));
    nowEl.title = line;
  }
}

function segEl(speaker, text, interim = false) {
  const div = document.createElement("div");
  div.className = "seg" + (interim ? " interim" : "");
  const b = document.createElement("b");
  b.textContent = speaker + ":";
  div.append(b, document.createTextNode(text));
  return div;
}

/** Chat-style feed, oldest at top, newest at the bottom (like Claude). */
function renderFeed(scrollToEnd = false) {
  const doc = feedEl.ownerDocument;
  const nearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 120;
  feedEl.innerHTML = "";
  if (!live.order.length) {
    feedEl.innerHTML = FLOAT
      ? `<p class="muted">Listening to your Mac's audio. When someone on the call asks a question, the answer appears here by itself.<br><br>You can also type anything to Claude below. Every answer has a Copy button.</p>`
      : `<p class="muted">Click <b>🎧 Listen</b> and pick the meeting tab (tick "Share tab audio"). When the interviewer asks a question, the answer appears here by itself.<br><br>Or use the desktop overlay (<code>npm run overlay</code>), which listens without any clicks.</p>`;
    return;
  }
  const ids = live.order.slice(-40);
  ids.forEach((id, idx) => {
    const it = live.items.get(id);
    const card = doc.createElement("div");
    card.className = "item" + (idx === ids.length - 1 ? " latest" : idx < ids.length - 3 ? " old" : "");

    const label = doc.createElement("div");
    label.className = "label";
    const name = doc.createElement("span");
    name.textContent = it.kind === "hint" ? "⚡ Answer" : "💬 Claude";
    const copy = doc.createElement("button");
    copy.type = "button";
    copy.className = "ghost copy";
    copy.textContent = "Copy";
    copy.disabled = !it.text;
    copy.addEventListener("click", () => copyText(copy, it.kind === "hint" ? sayLine(it.text) : it.text));
    label.append(name, copy);
    card.appendChild(label);

    if (it.kind === "hint" && it.prompt) {
      const heard = doc.createElement("div");
      heard.className = "heard";
      heard.textContent = `“${it.prompt.length > 160 ? "…" + it.prompt.slice(-160) : it.prompt}”`;
      card.appendChild(heard);
    }
    if (it.kind === "chat") {
      const you = doc.createElement("div");
      you.className = "you";
      you.textContent = it.prompt;
      card.appendChild(you);
    }
    const body = doc.createElement("div");
    body.className = "body" + (it.done ? "" : " streaming");
    body.innerHTML = md(it.text || (it.done ? "" : "…"));
    card.appendChild(body);
    if (it.error) {
      const err = doc.createElement("div");
      err.className = "err";
      err.textContent = it.error;
      card.appendChild(err);
    }
    feedEl.appendChild(card);
  });
  if (scrollToEnd || nearBottom) feedEl.scrollTop = feedEl.scrollHeight;
}

/** For automatic answers, "Copy" takes the ready-to-say answer; fall back to everything. */
function sayLine(text) {
  const m = text.match(/\*\*(?:Answer|Say):\*\*\s*([\s\S]*?)(?:\n\s*[-*]\s|\n\s*\n|$)/);
  return (m ? m[1] : text).replace(/\*\*/g, "").trim();
}

async function copyText(btn, text) {
  // Use the clipboard of the window the button is in (the pop-out has its own).
  const win = btn.ownerDocument.defaultView;
  try {
    await win.navigator.clipboard.writeText(text);
  } catch {
    const ta = btn.ownerDocument.createElement("textarea");
    ta.value = text;
    btn.ownerDocument.body.appendChild(ta);
    ta.select();
    btn.ownerDocument.execCommand("copy");
    ta.remove();
  }
  btn.textContent = "Copied ✓";
  setTimeout(() => (btn.textContent = "Copy"), 1500);
}

function requestAssist() {
  clearTimeout(autoTimer);
  const turn = theirTurn.trim();
  theirTurn = "";
  liveSend({ type: "assist", turn });
}
window.copilotAssist = requestAssist; // the overlay's ⌘⇧A shortcut

// × in the floating views. In the desktop overlay this only hides the window
// (it keeps listening; ⌘⇧Space brings it back). In Chrome's pop-out it closes it.
$("closeFloat").addEventListener("click", () => {
  const win = copilotEl.ownerDocument.defaultView;
  if (win !== window) win.close(); // Chrome pop-out: the panel goes back to the tab
  else window.close(); // overlay or fallback window
});

function sendAsk() {
  const text = askInput.value.trim();
  if (!text) return;
  askInput.value = "";
  liveSend({ type: "ask", text });
}
$("askForm").addEventListener("submit", (e) => {
  e.preventDefault();
  sendAsk();
});
askInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendAsk();
  }
});

const QUESTION_RE = /\?|\b(what|why|how|when|where|which|who|tell me|can you|could you|would you|walk me|describe|give me|have you|do you|did you|are you|talk (me )?(through|about)|explain|share)\b/i;
const AUTO_DELAY = 1500; // ms of quiet from the interviewer before answering

function onFinalSegment(speaker, text) {
  liveSend({ type: "segment", speaker, text });
  if (!autoBox.checked) return;
  // With call audio we know who the interviewer is: answer every turn they finish.
  // Mic-only can't tell voices apart, so only react to things that sound like questions.
  const fromThem = speaker !== "You";
  if (!fromThem) return;
  theirTurn += " " + text;
  clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    const turn = theirTurn.trim();
    const words = turn.split(/\s+/).length;
    if (words >= 4 && (callCapture || QUESTION_RE.test(turn))) requestAssist();
  }, AUTO_DELAY);
}

const liveRec = recognizer((text, isFinal) => {
  const speaker = callCapture ? "You" : "Room";
  if (isFinal) onFinalSegment(speaker, text.trim());
  else liveSend({ type: "interim", speaker, text });
});

$("liveMic").addEventListener("click", () => {
  if (!liveRec) return toast("This browser has no speech recognition. Use Chrome, Edge or Safari, or Listen to call.", true);
  if (liveRec.active) liveRec.stop();
  else liveRec.start();
  $("liveMic").classList.toggle("on", liveRec.active);
  updateLiveStatus();
});

listenBtn.addEventListener("click", () => toggleListening());

const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
let wakeLock = null;

async function keepScreenOn(on) {
  // Phones stop recording when the screen locks, so hold a wake lock while listening.
  try {
    if (on && "wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {}
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && callCapture) keepScreenOn(true);
});

async function toggleListening() {
  if (callCapture) return stopCall();
  // Phones and the room: the device microphone. Overlay: the Mac's system audio.
  // Desktop browser: a shared tab's audio.
  const useMic = !OVERLAY && (IS_MOBILE || !navigator.mediaDevices?.getDisplayMedia);
  if (useMic && !window.isSecureContext) {
    return showError("The microphone needs the https:// link. On your computer open Setup → 📱 Open on your phone and scan the QR code.");
  }
  // Create and start audio inside the tap itself; phones refuse to start it later.
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume().catch(() => {});
  let media = null;
  try {
    // Re-read config: local Whisper takes a few seconds to load after the server starts.
    window.copilotConfig = await api("/api/config").catch(() => window.copilotConfig);
    const cfg = window.copilotConfig || {};
    const engine = cfg.whisper ? "whisper" : cfg.deepgram && !useMic ? "deepgram" : null;
    if (!engine) throw new Error("No transcriber: local Whisper isn't running on the computer. See README → Local Whisper.");
    if (useMic) {
      media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } else {
      // Overlay: granted automatically as system audio. Browser: pick the meeting tab and tick "Share tab audio".
      media = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      media.getVideoTracks().forEach((t) => t.stop());
    }
    const audio = media.getAudioTracks();
    console.log(`[copilot] capture (${useMic ? "mic" : "system/tab"}): ${audio.length} audio track(s), state ${audio[0]?.readyState}`);
    if (!audio.length) throw new Error('No audio captured. Choose the meeting tab and tick "Share tab audio".');
    if (audio[0].readyState === "ended") {
      throw new Error(OVERLAY
        ? "No system audio. Allow it in System Settings → Privacy & Security → Screen & System Audio Recording, then restart the overlay."
        : "The audio stopped immediately. Try again.");
    }
    const speaker = useMic ? "Room" : "Interviewer";
    const stopEngine = engine === "deepgram" ? startDeepgram(audio) : await startLocalWhisper(audio, ctx, speaker);
    const stream = media;
    callCapture = {
      engine,
      source: useMic ? "mic" : OVERLAY ? "system" : "tab",
      stop() {
        stopEngine();
        stream.getTracks().forEach((t) => t.stop());
        if (ctx.state !== "closed") ctx.close();
      },
    };
    audio[0].addEventListener("ended", stopCall);
    keepScreenOn(true);
    updateLiveStatus();
  } catch (err) {
    console.log(`[copilot] listen failed: ${err.name}: ${err.message}`);
    media?.getTracks().forEach((t) => t.stop());
    if (ctx.state !== "closed") ctx.close();
    if (err.name === "NotAllowedError") showError(useMic ? "Microphone access was blocked. Allow it for this site in your browser settings, then tap Listen again." : "Sharing was cancelled.");
    else showError(err.message);
  }
}

/** Errors must be visible in the overlay too, where the page toast is hidden. */
function showError(text) {
  toast(text, true);
  if (FLOAT) {
    nowEl.hidden = false;
    nowEl.textContent = "⚠ " + text;
    nowEl.title = text;
  }
}

function startDeepgram(audio) {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const lang = $("lang").value.split("-")[0];
  const ws = new WebSocket(`${scheme}://${location.host}/ws/transcribe?t=${encodeURIComponent(TOKEN)}&lang=${lang}`);
  ws.binaryType = "arraybuffer";
  const recorder = new MediaRecorder(new MediaStream(audio), { mimeType: "audio/webm;codecs=opus" });
  recorder.ondataavailable = (e) => e.data.size && ws.readyState === WebSocket.OPEN && ws.send(e.data);
  ws.onopen = () => recorder.start(250);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "error") toast(msg.message, true);
    else if (msg.type === "transcript") {
      if (msg.isFinal) onFinalSegment("Interviewer", msg.text);
      else liveSend({ type: "interim", speaker: "Interviewer", text: msg.text });
    }
  };
  ws.onclose = () => callCapture && stopCall();
  return () => {
    if (recorder.state !== "inactive") recorder.stop();
    ws.close();
  };
}

/**
 * Local Whisper: resample the audio to 16 kHz, cut it into utterances with a
 * simple energy-based voice detector, and send each one to the server as WAV.
 */
async function startLocalWhisper(audio, ctx, speaker = "Interviewer") {
  const RATE = 16000;
  const src = ctx.createMediaStreamSource(new MediaStream(audio));
  const mute = ctx.createGain();
  mute.gain.value = 0; // keep the graph running without playing the audio back

  // Downsample from the device rate (usually 44.1 or 48 kHz) by averaging.
  const ratio = ctx.sampleRate / RATE;
  let rsBuf = new Float32Array(0);
  let rsPos = 0;
  const resample = (input) => {
    if (Math.abs(ratio - 1) < 1e-6) return input;
    const buf = new Float32Array(rsBuf.length + input.length);
    buf.set(rsBuf);
    buf.set(input, rsBuf.length);
    const out = new Float32Array(Math.floor((buf.length - rsPos) / ratio));
    let n = 0;
    let pos = rsPos;
    while (pos + ratio <= buf.length && n < out.length) {
      const a = Math.floor(pos);
      const b = Math.max(a + 1, Math.floor(pos + ratio));
      let sum = 0;
      for (let k = a; k < b; k++) sum += buf[k];
      out[n++] = sum / (b - a);
      pos += ratio;
    }
    const keep = Math.floor(pos);
    rsBuf = buf.slice(keep);
    rsPos = pos - keep;
    return out.subarray(0, n);
  };

  let node;
  let onSamples = () => {};
  if (ctx.audioWorklet && window.AudioWorkletNode) {
    const tapCode = `class Tap extends AudioWorkletProcessor {
      process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
    }
    registerProcessor("tap", Tap);`;
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([tapCode], { type: "application/javascript" })));
    node = new AudioWorkletNode(ctx, "tap");
    node.port.onmessage = ({ data }) => onSamples(resample(data));
  } else {
    node = ctx.createScriptProcessor(4096, 1, 1); // older Safari
    node.onaudioprocess = (e) => onSamples(resample(e.inputBuffer.getChannelData(0).slice(0)));
  }
  src.connect(node).connect(mute).connect(ctx.destination);

  const FRAME = 480; // 30 ms
  const END_SILENCE = 700; // ms of quiet that ends an utterance
  const MAX_LEN = 15 * RATE; // cut long monologues every 15 s
  const MIN_SPEECH = 0.4 * RATE;
  const PREROLL = 10; // frames (300 ms) kept from before speech starts

  let pending = new Float32Array(0);
  let noise = 0.003;
  let speaking = false;
  let quietMs = 0;
  let voiced = 0;
  let chunks = [];
  const preroll = [];
  let queue = Promise.resolve();

  const flush = () => {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const samples = new Float32Array(total);
    let o = 0;
    for (const c of chunks) samples.set(c, (o += c.length) - c.length);
    chunks = [];
    if (voiced < MIN_SPEECH) return;
    voiced = 0;
    const wav = encodeWav(samples, RATE);
    const lang = $("lang").value.split("-")[0];
    queue = queue.then(async () => {
      try {
        const res = await fetch(`/api/transcribe?lang=${lang}`, {
          method: "POST",
          headers: { "Content-Type": "audio/wav", "x-access-token": TOKEN },
          body: wav,
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || res.statusText);
        liveSend({ type: "interim", speaker, text: "" });
        if (json.text) onFinalSegment(speaker, json.text);
        if (OVERLAY) console.log(`[copilot] heard: ${json.text || "(nothing)"}`);
      } catch (err) {
        toast(err.message, true);
      }
    });
  };

  onSamples = (data) => {
    const merged = new Float32Array(pending.length + data.length);
    merged.set(pending);
    merged.set(data, pending.length);
    let i = 0;
    for (; i + FRAME <= merged.length; i += FRAME) {
      const frame = merged.slice(i, i + FRAME);
      let sum = 0;
      for (const v of frame) sum += v * v;
      const rms = Math.sqrt(sum / FRAME);
      const loud = rms > Math.max(0.006, noise * 3);
      if (!speaking) {
        noise = noise * 0.95 + rms * 0.05; // track the background level while quiet
        preroll.push(frame);
        if (preroll.length > PREROLL) preroll.shift();
        if (loud) {
          speaking = true;
          quietMs = 0;
          chunks = preroll.splice(0);
          voiced = FRAME;
          liveSend({ type: "interim", speaker, text: "🎙 …" });
        }
        continue;
      }
      chunks.push(frame);
      if (loud) {
        quietMs = 0;
        voiced += FRAME;
      } else quietMs += 30;
      const len = chunks.length * FRAME;
      if (quietMs >= END_SILENCE || len >= MAX_LEN) {
        speaking = quietMs < END_SILENCE; // a 15 s cut continues straight into the next utterance
        quietMs = 0;
        flush();
      }
    }
    pending = merged.slice(i);
  };

  return () => {
    if (chunks.length) flush();
    onSamples = () => {};
    src.disconnect();
  };
}

function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

function stopCall() {
  if (!callCapture) return;
  const capture = callCapture;
  callCapture = null;
  capture.stop();
  keepScreenOn(false);
  updateLiveStatus();
}

function updateLiveStatus() {
  const parts = [];
  if (liveRec?.active) parts.push(callCapture ? "mic = You" : "mic listening");
  if (callCapture) parts.push(`${callCapture.source === "mic" ? "microphone" : "call audio"} (${callCapture.engine === "whisper" ? "local Whisper" : "Deepgram"})`);
  $("liveStatus").textContent = parts.join(" · ");
  listenBtn.textContent = callCapture ? "🎧 Listening" : "🎧 Listen";
  listenBtn.classList.toggle("on", Boolean(callCapture));
}

$("liveClear").addEventListener("click", () => {
  if (confirm("Clear the live transcript and hints on every device?")) liveSend({ type: "clear" });
});

$("liveToDebrief").addEventListener("click", () => {
  $("debriefTranscript").value = live.segments.map((s) => `${s.speaker}: ${s.text}`).join("\n");
  showTab("debrief");
});

// Space = answer what they just asked, when you're not typing.
function spaceToAssist(e) {
  const tag = e.target?.tagName;
  const onLive = $("tab-live").classList.contains("active") || e.currentTarget !== document;
  if (e.code === "Space" && !["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(tag) && onLive) {
    e.preventDefault();
    requestAssist();
  }
}
document.addEventListener("keydown", spaceToAssist);

// Pop out: a small always-on-top window (Chrome/Edge Document Picture-in-Picture)
// holding the whole copilot panel: auto answers, chat box and copy buttons.
let pipWindow = null;
const copilotHome = copilotEl.parentElement;

$("livePop").addEventListener("click", async () => {
  // On a Mac, the floating window is the desktop overlay: show it (or start it).
  if (window.copilotConfig?.platform === "darwin") {
    try {
      const r = await api("/api/overlay", {});
      toast(r.started ? "Starting the floating window… (a few seconds)" : "Floating window is open (top-right of your screen).");
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }
  if (pipWindow) return pipWindow.close();
  if (!("documentPictureInPicture" in window)) {
    toast("Always-on-top pop-out needs Chrome or Edge. Opening a normal small window instead.");
    window.open(`/?view=float#live`, "copilot-float", "popup,width=420,height=640");
    return;
  }
  try {
    pipWindow = await documentPictureInPicture.requestWindow({ width: 420, height: 640 });
  } catch (err) {
    toast(`Couldn't open the pop-out: ${err.message}`, true);
    return;
  }
  // The pop-out is a blank document: copy every stylesheet into it.
  for (const sheet of document.styleSheets) {
    try {
      const style = pipWindow.document.createElement("style");
      style.textContent = [...sheet.cssRules].map((r) => r.cssText).join("\n");
      pipWindow.document.head.appendChild(style);
    } catch {
      const link = pipWindow.document.createElement("link");
      link.rel = "stylesheet";
      link.href = sheet.href;
      pipWindow.document.head.appendChild(link);
    }
  }
  pipWindow.document.title = "Interview Copilot";
  pipWindow.document.body.className = "float";
  const main = pipWindow.document.createElement("main");
  pipWindow.document.body.appendChild(main);
  main.appendChild(copilotEl);
  pipWindow.document.addEventListener("keydown", spaceToAssist);
  renderFeed(true);
  $("livePop").textContent = "⧉ Close pop-out";
  pipWindow.addEventListener("pagehide", () => {
    copilotHome.prepend(copilotEl);
    pipWindow = null;
    $("livePop").textContent = "⧉ Pop out";
    renderFeed(true);
  });
});

// ---------- debrief ----------

$("useLive").addEventListener("click", () => {
  $("debriefTranscript").value = live.segments.map((s) => `${s.speaker}: ${s.text}`).join("\n");
});
$("useMock").addEventListener("click", () => {
  const turns = JSON.parse(localStorage.getItem("copilot.mock") || "[]");
  $("debriefTranscript").value = turns.map((t) => `${t.role === "interviewer" ? "Interviewer" : "Me"}: ${t.text.replace("[END]", "")}`).join("\n\n");
});
$("runDebrief").addEventListener("click", async () => {
  $("runDebrief").disabled = true;
  try {
    await streamInto($("debriefOut"), "/api/debrief", { transcript: $("debriefTranscript").value, notes: $("debriefNotes").value });
  } catch {}
  $("runDebrief").disabled = false;
});

// ---------- boot ----------

if (FLOAT) document.body.classList.add("float");
if (OVERLAY) document.body.classList.add("overlay");
loadSetup();
loadPhoneCard();
connectLive();
renderFeed(true);
renderMock();
if (OVERLAY) setTimeout(() => toggleListening(), 600); // overlay: listen right away, no clicks
showTab(FLOAT ? "live" : location.hash.slice(1) || "setup");
