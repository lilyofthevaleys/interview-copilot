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
      ` · Call-audio transcription: ${config.deepgram ? "on" : "off (add DEEPGRAM_API_KEY)"}`;
    window.copilotConfig = config;
    return profile;
  } catch (err) {
    toast(err.message, true);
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

// Cached because the hints panel can move into the pop-out window's document.
const hintsEl = $("hints");
const askInput = $("askInput");
const liveConn = $("liveConn");

const live = { ws: null, segments: [], assists: new Map(), order: [], interim: {} };
let callCapture = null; // { stream, recorder, ws }
let autoTimer = null;

function liveSend(msg) {
  if (live.ws?.readyState === WebSocket.OPEN) live.ws.send(JSON.stringify(msg));
  else toast("Not connected to the copilot server.", true);
}

function connectLive() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}/ws/live?t=${encodeURIComponent(TOKEN)}`);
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
      live.assists = new Map(msg.assists.map((a) => [a.id, a]));
      live.order = msg.assists.map((a) => a.id);
      live.interim = {};
      renderTranscript();
      renderHints();
    } else if (msg.type === "segment") {
      live.segments.push(msg.segment);
      delete live.interim[msg.segment.speaker];
      renderTranscript();
    } else if (msg.type === "interim") {
      live.interim[msg.speaker] = msg.text;
      renderTranscript();
    } else if (msg.type === "assist") {
      if (!live.assists.has(msg.assist.id)) live.order.unshift(msg.assist.id);
      live.assists.set(msg.assist.id, msg.assist);
      renderHints();
    } else if (msg.type === "notice") toast(msg.text, true);
  };
}

function renderTranscript() {
  const el = $("transcript");
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  el.innerHTML = "";
  for (const s of live.segments.slice(-300)) el.appendChild(segEl(s.speaker, s.text));
  for (const [speaker, text] of Object.entries(live.interim)) if (text) el.appendChild(segEl(speaker, text, true));
  if (nearBottom) el.scrollTop = el.scrollHeight;
}

function segEl(speaker, text, interim = false) {
  const div = document.createElement("div");
  div.className = "seg" + (interim ? " interim" : "");
  const b = document.createElement("b");
  b.textContent = speaker + ":";
  div.append(b, document.createTextNode(text));
  return div;
}

function renderHints() {
  const el = hintsEl;
  el.innerHTML = "";
  for (const id of live.order.slice(0, 8)) {
    const a = live.assists.get(id);
    const card = document.createElement("div");
    card.className = "hint" + (a.done ? "" : " streaming");
    card.innerHTML = md(a.text || (a.done ? "" : "Thinking…"));
    if (a.error) {
      const err = document.createElement("div");
      err.className = "err";
      err.textContent = a.error;
      card.appendChild(err);
    }
    el.appendChild(card);
  }
  if (!live.order.length) el.innerHTML = `<p class="muted">Start the mic or call audio, then tap <b>Assist</b> (or press Space) when a question comes in. Auto-assist fires on questions by itself.</p>`;
}

function requestAssist() {
  clearTimeout(autoTimer);
  const question = askInput.value.trim();
  askInput.value = "";
  liveSend({ type: "assist", question });
}

$("askForm").addEventListener("submit", (e) => {
  e.preventDefault();
  requestAssist();
});

const QUESTION_RE = /\?\s*$|^(what|why|how|when|where|which|who|tell me|can you|could you|would you|walk me|describe|give me|have you|do you|did you|are you|talk me|explain)\b/i;

function onFinalSegment(speaker, text) {
  liveSend({ type: "segment", speaker, text });
  // Auto-assist only listens to the other side when call audio is running.
  const fromThem = callCapture ? speaker === "Interviewer" : true;
  if ($("liveAuto").checked && fromThem && QUESTION_RE.test(text.trim())) {
    clearTimeout(autoTimer);
    // Wait for them to finish the question before asking for help.
    autoTimer = setTimeout(requestAssist, 1600);
  } else if (autoTimer && fromThem) {
    // They kept talking: push the timer back.
    clearTimeout(autoTimer);
    autoTimer = setTimeout(requestAssist, 1600);
  }
}

const liveRec = recognizer((text, isFinal) => {
  const speaker = callCapture ? "You" : "Room";
  if (isFinal) onFinalSegment(speaker, text.trim());
  else liveSend({ type: "interim", speaker, text });
});

$("liveMic").addEventListener("click", () => {
  if (!liveRec) return toast("This browser has no speech recognition. Use Chrome, Edge or Safari, or call audio.", true);
  if (liveRec.active) liveRec.stop();
  else liveRec.start();
  $("liveMic").classList.toggle("on", liveRec.active);
  updateLiveStatus();
});

$("liveCall").addEventListener("click", async () => {
  if (callCapture) return stopCall();
  if (!window.copilotConfig?.deepgram) return toast("Call audio needs DEEPGRAM_API_KEY in .env. Mic mode works without it.", true);
  if (!navigator.mediaDevices?.getDisplayMedia) return toast("This browser can't capture tab audio. Use desktop Chrome or Edge.", true);
  try {
    // Pick the meeting tab (or the whole screen) and tick "Share audio".
    const media = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    media.getVideoTracks().forEach((t) => t.stop());
    const audio = media.getAudioTracks();
    if (!audio.length) {
      toast('No audio captured. Choose the meeting tab and tick "Share tab audio".', true);
      return;
    }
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
    audio[0].addEventListener("ended", stopCall);
    callCapture = { stream: media, recorder, ws };
    $("liveCall").classList.add("on");
    updateLiveStatus();
  } catch (err) {
    if (err.name !== "NotAllowedError") toast(err.message, true);
  }
});

function stopCall() {
  if (!callCapture) return;
  const { stream, recorder, ws } = callCapture;
  callCapture = null;
  if (recorder.state !== "inactive") recorder.stop();
  stream.getTracks().forEach((t) => t.stop());
  ws.close();
  $("liveCall").classList.remove("on");
  updateLiveStatus();
}

function updateLiveStatus() {
  const parts = [];
  if (liveRec?.active) parts.push(callCapture ? "mic = You" : "mic listening");
  if (callCapture) parts.push("call audio = Interviewer");
  $("liveStatus").textContent = parts.join(" · ");
}

$("liveClear").addEventListener("click", () => {
  if (confirm("Clear the live transcript and hints on every device?")) liveSend({ type: "clear" });
});

$("liveToDebrief").addEventListener("click", () => {
  $("debriefTranscript").value = live.segments.map((s) => `${s.speaker}: ${s.text}`).join("\n");
  showTab("debrief");
});

// Space = Assist, when you're not typing.
function spaceToAssist(e) {
  const tag = e.target?.tagName;
  if (e.code === "Space" && !["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(tag) && $("tab-live").classList.contains("active")) {
    e.preventDefault();
    requestAssist();
  }
}
document.addEventListener("keydown", spaceToAssist);

// Pop out: an always-on-top floating window with just the hints.
let pipWindow = null;
$("livePop").addEventListener("click", async () => {
  if (pipWindow) return pipWindow.close();
  if (!("documentPictureInPicture" in window)) {
    // Fallback (Safari / Firefox): a small normal window. Not always-on-top.
    window.open(`/?view=float#live`, "copilot-float", "width=400,height=600");
    return;
  }
  pipWindow = await documentPictureInPicture.requestWindow({ width: 400, height: 560 });
  const link = pipWindow.document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/styles.css";
  pipWindow.document.head.appendChild(link);
  pipWindow.document.body.className = "float";
  const panel = $("hintsPanel");
  const home = panel.parentElement;
  pipWindow.document.body.appendChild(panel);
  pipWindow.document.addEventListener("keydown", (e) => {
    if (e.code === "Space" && e.target.tagName !== "INPUT") {
      e.preventDefault();
      requestAssist();
    }
  });
  $("livePop").textContent = "⧉ Close pop-out";
  pipWindow.addEventListener("pagehide", () => {
    home.prepend(panel);
    pipWindow = null;
    $("livePop").textContent = "⧉ Pop out";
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
loadSetup();
connectLive();
renderHints();
renderMock();
showTab(FLOAT ? "live" : location.hash.slice(1) || "setup");
