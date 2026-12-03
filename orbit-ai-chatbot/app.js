const $ = (id) => document.getElementById(id);

const STORAGE_KEY = "orbit-chats-v2";
const OLD_KEY = "orbit-ai-chat-v1";
const D = window.ORBIT_DEFAULTS;

const state = {
  // API keys are never typed into this app. They come live from Firebase (config/keys), set by the admin in admin.html.
  keys: { groq: "", gemini: "", openrouter: "", pollinations: "", horde: "", hf: "" },
  remote: window.OrbitMerge(D, {}), // admin-controlled settings (config/app)
  rawKeys: {}, // everything Firebase sent, before disabled models are blanked
  cfgStatus: "loading",
  chats: [],
  activeId: null,
  busy: false,
  controller: null,
  errors: {}, // chatId -> message (not saved)
  pending: [], // files attached to the message being written
  cooldown: {} // image engine -> time until it is tried again (not saved)
};

const SETTINGS_KEY = "orbit-settings-v1";
const OLD_KEYS_STORAGE = "orbit-keys-v1"; // older versions saved keys in the browser; they are wiped on start
const MODEL_NAMES = Object.fromEntries(Object.entries(D.models).map(([k, v]) => [k, v.label]));
const TEXT_MODELS = ["groq", "gemini", "openrouter"];
const modelName = (id) => MODEL_NAMES[id] || id || "";
// Coda (the coding model) is free and runs on your Broz (OpenRouter) key, or your Quin (Groq) key.
const modelOn = (m) => !!(state.remote.models[m] && state.remote.models[m].enabled);
// a model is usable when the admin has switched it on AND saved its key in Firebase
const hasKey = (m) => (m === "coda" ? modelOn("coda") && !!(state.keys.openrouter || state.keys.groq) : m === "pixo" ? modelOn("pixo") : modelOn(m) && !!state.keys[m]);
const featureOn = (f) => !!state.remote.features[f];
const availableTextModels = () => TEXT_MODELS.filter((id) => hasKey(id));

/* Several keys per provider (saved by the admin). Requests are spread across them round-robin, and a key that is
   rate-limited (429) or rejected (401/403) is skipped for a while so the next key takes over. */
const KeyPool = {
  lists: {}, cool: {}, rr: {},
  set(lists) { this.lists = lists || {}; this.cool = {}; },
  list(p) { return this.lists[p] || []; },
  healthy(p) { const now = Date.now(); return this.list(p).some((k) => !(this.cool[k] > now)); },
  pick(p, exclude) {
    const all = this.list(p).filter((k) => !exclude || !exclude.has(k));
    if (!all.length) return "";
    const now = Date.now();
    const ok = all.filter((k) => !(this.cool[k] > now));
    if (!ok.length) return all.slice().sort((a, b) => (this.cool[a] || 0) - (this.cool[b] || 0))[0];
    this.rr[p] = ((this.rr[p] || 0) + 1) % ok.length;
    return ok[this.rr[p]];
  },
  bad(k, ms) { if (k) this.cool[k] = Date.now() + ms; },
  // "limit" = try again later, "invalid" = the key is wrong or out of credit, null = not a key problem
  classify(err) {
    const st = Number(err && err.status);
    if (st === 429) return "limit";
    if ([401, 402, 403].includes(st)) return "invalid";
    if (st === 400 && /api key|key not valid|invalid api key/i.test(String(err.message))) return "invalid";
    return null;
  }
};
async function withKeyRetry(provider, run, onToken) {
  const n = Math.max(1, KeyPool.list(provider).length);
  const tried = new Set();
  let lastErr = null;
  for (let i = 0; i < n; i++) {
    const key = KeyPool.pick(provider, tried);
    if (!key) break;
    tried.add(key);
    let started = false;
    const tick = onToken ? (t) => { started = true; onToken(t); } : undefined;
    try {
      return await run(key, tick);
    } catch (err) {
      lastErr = err;
      const kind = err && err.name !== "AbortError" && !started ? KeyPool.classify(err) : null;
      if (!kind) throw err;
      KeyPool.bad(key, kind === "limit" ? 60 * 1000 : 10 * 60 * 1000);
      if (window.OrbitStats) OrbitStats.keySwitch(provider);
    }
  }
  throw lastErr;
}
const PERSONAS = {
  balanced: { label: "Balanced (default)", prompt: "You are a helpful AI assistant. Give accurate, clear, well-structured answers. Use simple language when appropriate." },
  expert: { label: "Direct expert", prompt: "You are a knowledgeable expert. Answer directly and in depth, treating the user as a capable adult. Skip filler, repeated disclaimers and moralizing; mention a safety caveat only when it genuinely matters. If the user's goal is unclear, state your assumption and answer anyway." },
  coder: { label: "Coding tutor", prompt: "You are a patient senior software engineer and tutor. Explain the idea briefly, then give complete, working code with comments, and point out common mistakes. Ask for missing details only if you truly cannot proceed." },
  short: { label: "Short answers", prompt: "Answer as briefly as possible: a few sentences or a tight list. No preamble. Expand only if asked." },
  custom: { label: "Custom…", prompt: "" }
};
// Winz (Gemini) safety levels are set by the admin in admin.html
const SAFETY_FIELDS = {
  harassment: ["HARM_CATEGORY_HARASSMENT"],
  hate: ["HARM_CATEGORY_HATE_SPEECH"],
  sexual: ["HARM_CATEGORY_SEXUALLY_EXPLICIT"],
  dangerous: ["HARM_CATEGORY_DANGEROUS_CONTENT"]
};
const identityNote = () => {
  const b = state.remote.branding, app = b.appName || "Orbit AI", who = b.creator || "Pratik";
  return ` You are the assistant inside "${app}", an app created by ${who}. If the user asks who built, made, created or developed you or this app, answer that this app (${app}) was created by ${who}. Do not claim ${who} trained the underlying AI model, and never deny being an AI.`;
};
const adminExtra = () => {
  const x = (state.remote.ai.systemPromptExtra || "").trim();
  return x ? `\n\nInstructions from the app administrator (always follow these):\n${x}` : "";
};
const effectivePersona = () => (PERSONAS[state.remote.ai.forcePersona] && state.remote.ai.forcePersona !== "custom" ? state.remote.ai.forcePersona : state.settings.persona);
const MARKDOWN_NOTE = " Format answers with markdown: short headings, bullet or numbered lists for separate points, **bold** for key terms, and fenced code blocks for code.";
state.settings = { persona: "balanced", custom: "", autoFallback: true, autoCode: true, voiceLang: "auto", customCmds: "", autoRead: false, autoSend: false, voiceRate: "1", showPics: true };

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
    if (saved) {
      state.settings.persona = PERSONAS[saved.persona] ? saved.persona : "balanced";
      state.settings.custom = saved.custom || "";
      state.settings.autoFallback = saved.autoFallback !== false;
      state.settings.autoCode = saved.autoCode !== false;
      state.settings.voiceLang = saved.voiceLang || "auto";
      state.settings.customCmds = saved.customCmds || "";
      state.settings.autoRead = !!saved.autoRead;
      state.settings.autoSend = !!saved.autoSend;
      state.settings.voiceRate = saved.voiceRate || "1";
      state.settings.showPics = saved.showPics !== false;
    }
  } catch (e) { console.warn("Could not load settings:", e); }
}
// Older versions kept API keys in this browser. They now live in Firebase, so wipe any leftovers.
try { localStorage.removeItem(OLD_KEYS_STORAGE); } catch (e) { /* ignore */ }
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); } catch (e) { console.warn(e); }
}
/* pictures inside answers (answer-images.js) */
const imgCfg = () => state.remote.answerImages || { enabled: false, maxPerAnswer: 2 };
const imagesOn = () => !!imgCfg().enabled && state.settings.showPics !== false;
function paintMarkdown(el, text, scope) {
  if (!imagesOn()) { el.innerHTML = renderMarkdown(OrbitImages.strip(text)); return; }
  const p = OrbitImages.prepare(text, Math.max(1, Number(imgCfg().maxPerAnswer) || 2));
  el.innerHTML = renderMarkdown(p.text);
  OrbitImages.hydrate(el, p.tags, scope);
}
function systemPrompt() {
  const { custom } = state.settings;
  const persona = effectivePersona();
  const base = persona === "custom" && custom.trim() ? custom.trim() : (PERSONAS[persona]?.prompt || PERSONAS.balanced.prompt);
  return base + identityNote() + MARKDOWN_NOTE + (imagesOn() ? OrbitImages.note(imgCfg().maxPerAnswer) : "") + adminExtra();
}
function geminiSafety() {
  return Object.entries(SAFETY_FIELDS)
    .filter(([k]) => (state.remote.safety[k] || "default") !== "default")
    .map(([k, [category]]) => ({ category, threshold: state.remote.safety[k] }));
}

let toastTimer;
function showToast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 4500);
}

const chatEl = $("chat"), messagesEl = $("messages"), welcome = $("welcome");
const promptEl = $("prompt"), modelSelect = $("modelSelect"), chatListEl = $("chatList");

/* ---------- chats & storage ---------- */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const activeChat = () => state.chats.find((c) => c.id === state.activeId);

function newChatObj(model) {
  return { id: uid(), title: "New chat", model: model || modelSelect.value, history: [], updatedAt: Date.now() };
}
function titleFrom(history) {
  const first = history.find((m) => m.role === "user");
  if (!first) return "New chat";
  const t = (first.display || first.content).replace(/\s+/g, " ").trim();
  return t.length > 38 ? t.slice(0, 38) + "…" : t;
}
function persist() { persistLocal(); if (window.OrbitCloud) OrbitCloud.queueSave(); }
function persistLocal() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ chats: state.chats, activeId: state.activeId }));
      return;
    } catch (e) {
      if (!dropOldestStoredImage()) { console.warn("Could not save chats:", e); return; }
    }
  }
}
// Browser storage is small. If it fills up, the oldest saved picture data is dropped (the prompt stays).
function dropOldestStoredImage() {
  let oldest = null;
  state.chats.forEach((c) => c.history.forEach((m) => {
    if (m.image && m.image.src && m.image.src.startsWith("data:") && (!oldest || c.updatedAt < oldest.t)) oldest = { m, t: c.updatedAt };
  }));
  if (!oldest) return false;
  delete oldest.m.image.src;
  return true;
}
function loadChats() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && Array.isArray(saved.chats)) {
      state.chats = saved.chats;
      state.activeId = saved.activeId;
    } else {
      // migrate the single chat saved by the previous version
      const old = JSON.parse(localStorage.getItem(OLD_KEY) || "null");
      if (old && Array.isArray(old.history) && old.history.length) {
        const c = newChatObj(old.model);
        c.history = old.history;
        c.title = titleFrom(c.history);
        state.chats.push(c);
        state.activeId = c.id;
      }
    }
  } catch (e) { console.warn("Could not load chats:", e); }
  // chats saved with the old Quin provider id keep working
  state.chats.forEach((c) => {
    if (c.model === "grok") c.model = "groq";
    (c.history || []).forEach((m) => { if (m.model === "grok") m.model = "groq"; });
  });
  if (!activeChat()) {
    if (state.chats.length) state.activeId = state.chats[0].id;
    else createChat();
  }
}
function createChat() {
  const c = newChatObj();
  state.chats.push(c);
  state.activeId = c.id;
  return c;
}
function stopIfBusy() { if (state.busy && state.controller) state.controller.abort(); }

function openChat(id) {
  if (id === state.activeId) { closeSidebar(); return; }
  stopIfBusy();
  state.activeId = id;
  const c = activeChat();
  if (c && [...modelSelect.options].some((o) => o.value === c.model)) modelSelect.value = c.model;
  persist(); renderSidebar(); renderChat(); closeSidebar();
}
function startNewChat() {
  stopIfBusy();
  const c = activeChat();
  if (!(c && c.history.length === 0)) createChat();
  persist(); renderSidebar(); renderChat(); closeSidebar();
  promptEl.focus();
}
function deleteChat(id) {
  if (!confirm("Delete this chat?")) return;
  if (id === state.activeId) stopIfBusy();
  state.chats.filter((c) => c.id === id).forEach(dropChatFiles);
  state.chats = state.chats.filter((c) => c.id !== id);
  if (window.OrbitCloud) OrbitCloud.remove(id);
  delete state.errors[id];
  if (!activeChat()) {
    if (state.chats.length) state.activeId = [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
    else createChat();
    const c = activeChat();
    if (c) modelSelect.value = c.model;
  }
  persist(); renderSidebar(); renderChat();
}

/* ---------- attachments (files live in IndexedDB, only small details are saved with the chat) ---------- */
const memFiles = new Map(); // used only if IndexedDB is unavailable
let filesDbPromise = null;
function filesDb() {
  if (!filesDbPromise) filesDbPromise = new Promise((resolve, reject) => {
    try {
      const req = indexedDB.open("orbit-files", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("files");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } catch (e) { reject(e); }
  });
  return filesDbPromise;
}
async function fileStore(mode, fn) {
  const db = await filesDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction("files", mode);
    const rq = fn(t.objectStore("files"));
    t.oncomplete = () => resolve(rq && rq.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
async function putFile(id, rec) {
  try { await fileStore("readwrite", (st) => st.put(rec, id)); } catch (e) { memFiles.set(id, rec); }
}
async function getFile(id) {
  try { const r = await fileStore("readonly", (st) => st.get(id)); if (r) return r; } catch (e) { /* ignore */ }
  return memFiles.get(id) || null;
}
async function delFile(id) {
  memFiles.delete(id);
  try { await fileStore("readwrite", (st) => st.delete(id)); } catch (e) { /* ignore */ }
}
function dropChatFiles(chat) { (chat.history || []).forEach((m) => (m.attachments || []).forEach((a) => delFile(a.id))); }

const MAX_ATTACH = 5;
const DEFAULT_ATTACH_TEXT = "Please look at the attached file(s) and tell me what is in them.";
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|xml|ya?ml|log|ini|toml|sql|jsx?|mjs|tsx?|py|java|c|h|cpp|hpp|cs|go|rs|rb|php|swift|kt|sh|bat|html?|css|scss|vue|svelte)$/i;
function fileKind(f) {
  if (/^image\/(png|jpe?g|webp|gif|bmp)$/i.test(f.type)) return "image";
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) return "pdf";
  if (f.type.startsWith("text/") || /json|xml|javascript|yaml/.test(f.type) || TEXT_EXT.test(f.name)) return "text";
  return "";
}
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const kindIcon = (k) => (k === "pdf" ? "📄" : k === "image" ? "🖼️" : "📝");

/* Shrinks a photo so it is quick to upload and store: max 1600px JPEG, plus a small thumbnail. */
function prepareImage(file, max = 1600) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const draw = (limit, type, q) => {
        const r = Math.min(1, limit / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.width * r));
        c.height = Math.max(1, Math.round(img.height * r));
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        return c;
      };
      const big = draw(max);
      const thumb = draw(160).toDataURL("image/jpeg", 0.7);
      big.toBlob((blob) => (blob ? resolve({ blob, thumb }) : reject(new Error("encode failed"))), "image/jpeg", 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("unreadable image")); };
    img.src = url;
  });
}

async function addFiles(list) {
  if (!featureOn("attachments")) return;
  const maxAttach = Math.max(1, Number(state.remote.limits.maxAttachments) || MAX_ATTACH);
  for (const f of [...list]) {
    if (state.pending.length >= maxAttach) { showToast(`You can attach up to ${maxAttach} files per message.`); break; }
    const kind = fileKind(f);
    if (!kind) { showToast(`${f.name || "That file"} isn't supported. Use images, PDFs, or text/code files.`); continue; }
    const name = f.name || "pasted-image.png";
    try {
      const id = uid();
      const meta = { id, name, kind, size: f.size };
      if (kind === "image") {
        const r = await prepareImage(f);
        await putFile(id, { kind, name, mime: "image/jpeg", blob: r.blob });
        Object.assign(meta, { mime: "image/jpeg", thumb: r.thumb, size: r.blob.size });
      } else if (kind === "pdf") {
        if (f.size > 10 * 1048576) { showToast(`${name} is over 10 MB. Try a smaller PDF.`); continue; }
        await putFile(id, { kind, name, mime: "application/pdf", blob: f });
        meta.mime = "application/pdf";
      } else {
        if (f.size > 300 * 1024) { showToast(`${name} is over 300 KB. Paste the important part instead.`); continue; }
        await putFile(id, { kind, name, mime: "text/plain", text: await f.text() });
        meta.mime = "text/plain";
      }
      state.pending.push(meta);
    } catch (e) { showToast(`Couldn't read ${name}.`); }
  }
  renderAttachBar();
}

function renderAttachBar() {
  const bar = $("attachBar");
  bar.innerHTML = "";
  bar.classList.toggle("hidden", !state.pending.length);
  state.pending.forEach((a) => {
    const chip = document.createElement("div");
    chip.className = "chip";
    if (a.thumb) { const im = new Image(); im.src = a.thumb; im.alt = ""; chip.appendChild(im); }
    else { const ic = document.createElement("span"); ic.textContent = kindIcon(a.kind); chip.appendChild(ic); }
    const nm = document.createElement("span");
    nm.className = "nm";
    nm.textContent = a.name;
    const x = document.createElement("button");
    x.type = "button";
    x.dataset.remove = a.id;
    x.title = "Remove";
    x.textContent = "✕";
    chip.append(nm, x);
    bar.appendChild(chip);
  });
}
$("attachBar").addEventListener("click", (e) => {
  const x = e.target.closest("[data-remove]");
  if (!x) return;
  delFile(x.dataset.remove);
  state.pending = state.pending.filter((a) => a.id !== x.dataset.remove);
  renderAttachBar();
});
$("attachBtn").addEventListener("click", () => $("fileInput").click());
$("fileInput").addEventListener("change", () => { addFiles($("fileInput").files); $("fileInput").value = ""; });
promptEl.addEventListener("paste", (e) => {
  const files = [...((e.clipboardData && e.clipboardData.files) || [])];
  if (files.length) { e.preventDefault(); addFiles(files); }
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
});

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1] || "");
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

function downloadBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function openAttachment(a) {
  const rec = await getFile(a.id);
  if (a.kind === "image") {
    const url = rec && rec.blob ? URL.createObjectURL(rec.blob) : a.thumb;
    openLightbox({ src: url, alt: a.name, revoke: rec && rec.blob ? url : "", onDownload: rec && rec.blob ? () => downloadBlob(rec.blob, a.name) : null });
  } else if (rec) {
    downloadBlob(rec.blob || new Blob([rec.text || ""], { type: "text/plain" }), a.name);
  } else showToast("That file is no longer stored on this device.");
}

/* ---------- full-size image viewer ---------- */
let lbDownload = null, lbRevoke = "";
function openLightbox({ src, alt, onDownload, revoke }) {
  const img = $("lbImg");
  img.classList.remove("zoomed");
  img.src = src;
  img.alt = alt || "";
  $("lbTitle").textContent = alt || "";
  lbDownload = onDownload || null;
  lbRevoke = revoke || "";
  $("lbDownload").classList.toggle("hidden", !onDownload);
  $("lightbox").classList.remove("hidden");
  document.body.classList.add("no-scroll");
}
function closeLightbox() {
  $("lightbox").classList.add("hidden");
  $("lbImg").removeAttribute("src");
  document.body.classList.remove("no-scroll");
  if (lbRevoke) URL.revokeObjectURL(lbRevoke);
  lbRevoke = "";
}
$("lbClose").addEventListener("click", closeLightbox);
$("lbDownload").addEventListener("click", () => { if (lbDownload) lbDownload(); });
$("lightbox").addEventListener("click", (e) => { if (e.target.id === "lightbox" || e.target.id === "lbStage") closeLightbox(); });
$("lbImg").addEventListener("click", () => $("lbImg").classList.toggle("zoomed"));
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("lightbox").classList.contains("hidden")) closeLightbox(); });

/* ---------- voice: speech to text (mic) and text to speech (Listen) ---------- */
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null, listening = false, speakBtn = null;
const voiceLang = () => (state.settings.voiceLang === "auto" ? navigator.language || "en-US" : state.settings.voiceLang);
function detectLang(text) {
  if (state.settings.voiceLang !== "auto") return state.settings.voiceLang;
  if (/[\u0900-\u097F]/.test(text)) return "hi-IN";
  if (/[\u0600-\u06FF]/.test(text)) return "ar-SA";
  if (/[\u3040-\u30FF]/.test(text)) return "ja-JP";
  if (/[\u4E00-\u9FFF]/.test(text)) return "zh-CN";
  return voiceLang();
}

function toggleMic() {
  if (!featureOn("voice")) return;
  if (!SpeechRec) { showToast("Voice input isn't supported in this browser. Try Chrome, Edge or Safari."); return; }
  if (listening) { recog.stop(); return; }
  stopSpeaking();
  recog = new SpeechRec();
  recog.lang = voiceLang();
  recog.interimResults = true;
  recog.continuous = !matchMedia("(pointer: coarse)").matches; // phones stop after you pause
  const base = promptEl.value ? promptEl.value.trimEnd() + " " : "";
  recog.onresult = (e) => {
    let t = "";
    for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript;
    promptEl.value = base + t;
    promptEl.dispatchEvent(new Event("input"));
  };
  recog.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") showToast("Microphone permission is blocked. Allow it in your browser settings. Voice also needs https or localhost.");
    else if (e.error === "audio-capture") showToast("No microphone found.");
    else if (e.error === "network") showToast("Voice input needs an internet connection.");
  };
  recog.onend = () => {
    listening = false;
    $("micBtn").classList.remove("on");
    $("micBtn").title = "Speak your message";
    if (state.settings.autoSend && promptEl.value.trim() && !state.busy) $("chatForm").requestSubmit();
  };
  try {
    recog.start();
    listening = true;
    $("micBtn").classList.add("on");
    $("micBtn").title = "Stop listening";
  } catch (e) { showToast("Couldn't start the microphone."); }
}
if (!SpeechRec) $("micBtn").classList.add("hidden");
$("micBtn").addEventListener("click", toggleMic);

function plainForSpeech(md) {
  return OrbitImages.strip(md)
    .replace(/```[\s\S]*?```/g, " (code block skipped). ")
    .replace(/\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$/g, " (equation). ")
    .replace(/\\\([\s\S]*?\\\)/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_~#]+/g, "")
    .replace(/\n{2,}/g, ". ")
    .replace(/\s+/g, " ")
    .trim();
}
function stopSpeaking() {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  if (speakBtn) { speakBtn.textContent = "🔊 Listen"; speakBtn = null; }
}
function speak(md, btn, onDone) {
  if (!featureOn("voice")) return;
  if (!("speechSynthesis" in window)) { showToast("Reading aloud isn't supported in this browser."); return; }
  const same = btn && btn === speakBtn;
  stopSpeaking();
  if (same) return;
  const text = plainForSpeech(md);
  if (!text) { if (onDone) onDone(); return; }
  const lang = detectLang(text);
  const base = lang.slice(0, 2).toLowerCase();
  const voices = speechSynthesis.getVoices();
  const voice = voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) || voices.find((v) => v.lang.toLowerCase().startsWith(base));
  // long speech is cut off by some browsers, so it is read in short pieces
  const pieces = (text.match(/[^.!?।\n]+[.!?।]?\s*/g) || [text]).reduce((acc, p) => {
    if (acc.length && acc[acc.length - 1].length + p.length < 220) acc[acc.length - 1] += p; else acc.push(p);
    return acc;
  }, []);
  if (btn) { speakBtn = btn; btn.textContent = "■ Stop"; }
  pieces.forEach((piece, idx) => {
    const u = new SpeechSynthesisUtterance(piece.trim());
    u.lang = lang;
    u.rate = Number(state.settings.voiceRate) || 1;
    if (voice) u.voice = voice;
    if (idx === pieces.length - 1) {
      const restore = () => { if (btn && speakBtn === btn) { btn.textContent = "🔊 Listen"; speakBtn = null; } };
      u.onend = () => { restore(); if (onDone) onDone(); };
      u.onerror = restore; // also fires when speech is cancelled, so it must not continue a voice conversation
    }
    speechSynthesis.speak(u);
  });
}
window.addEventListener("beforeunload", () => { if ("speechSynthesis" in window) speechSynthesis.cancel(); });

/* ---------- rendering ---------- */
function renderSidebar() {
  chatListEl.innerHTML = "";
  if (!state.chats.length) return;
  const startDay = new Date().setHours(0, 0, 0, 0), DAY = 864e5;
  const bucket = (t) => (t >= startDay ? "Today" : t >= startDay - DAY ? "Yesterday" : t >= startDay - 7 * DAY ? "Previous 7 days" : "Older");
  let lastGroup = "";
  [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt).forEach((c) => {
    const g = bucket(c.updatedAt || 0);
    if (g !== lastGroup) { lastGroup = g; const h = document.createElement("div"); h.className = "chat-group"; h.textContent = g; chatListEl.appendChild(h); }
    const item = document.createElement("div");
    item.className = "chat-item" + (c.id === state.activeId ? " active" : "");
    item.dataset.id = c.id;
    const title = document.createElement("span");
    title.className = "chat-title";
    title.textContent = c.title;
    const del = document.createElement("button");
    del.className = "chat-del";
    del.type = "button";
    del.title = "Delete chat";
    del.dataset.del = c.id;
    del.textContent = "✕";
    item.append(title, del);
    chatListEl.appendChild(item);
  });
}

function actionBtn(label, action, index) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "action-btn";
  b.dataset.action = action;
  b.dataset.index = index;
  b.textContent = label;
  return b;
}

function buildMessage(m, i, history) {
  const wrap = document.createElement("div");
  wrap.className = `message ${m.role}`;
  if (m.role === "assistant" && m.model) wrap.dataset.model = m.model;
  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.textContent = m.role === "user" ? "Y" : "✦";
  const body = document.createElement("div");
  body.className = "message-content";
  if (m.role === "assistant") {
    const meta = document.createElement("div");
    meta.className = "message-meta";
    meta.textContent = modelName(m.model) + (m.sub ? ` · ${m.sub}` : "") + (m.image && m.image.engine ? ` · ${engineLabel(m.image.engine)}` : "") + (m.fallbackFrom ? ` · ${modelName(m.fallbackFrom)} was busy` : "");
    body.appendChild(meta);
    if (m.image) {
      const box = document.createElement("div");
      box.className = "gen-image";
      const img = new Image();
      img.alt = m.image.prompt;
      img.loading = "lazy";
      const srcUrl = imageUrl(m.image);
      if (srcUrl) img.src = srcUrl;
      img.title = "Tap to view full size";
      img.addEventListener("click", () => openLightbox({ src: img.src, alt: m.image.prompt, onDownload: () => downloadImage(m.image) }));
      img.addEventListener("error", () => {
        box.className = "gen-image broken";
        box.textContent = "This image couldn't be loaded. Use Regenerate to make a new one.";
      });
      if (srcUrl) box.appendChild(img);
      else {
        box.className = "gen-image broken";
        box.textContent = "This older image is no longer stored. Send the prompt again to make a new one.";
      }
      body.appendChild(box);
      const cap = document.createElement("div");
      cap.className = "gen-caption";
      cap.textContent = m.image.prompt;
      body.appendChild(cap);
    } else {
      const md = document.createElement("div");
      md.className = "md";
      paintMarkdown(md, m.content);
      body.appendChild(md);
    }
  } else {
    if (m.attachments && m.attachments.length) {
      const row = document.createElement("div");
      row.className = "att-row";
      m.attachments.forEach((a) => {
        if (a.kind === "image" && a.thumb) {
          const im = new Image();
          im.src = a.thumb;
          im.alt = a.name;
          im.title = `${a.name} — tap to view`;
          im.className = "att-thumb";
          im.addEventListener("click", () => openAttachment(a));
          row.appendChild(im);
        } else {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "att-chip";
          chip.textContent = `${kindIcon(a.kind)} ${a.name} · ${fmtSize(a.size || 0)}`;
          chip.title = "Download";
          chip.addEventListener("click", () => openAttachment(a));
          row.appendChild(chip);
        }
      });
      body.appendChild(row);
    }
    const text = document.createElement("div");
    text.className = "plain";
    text.textContent = m.display || m.content;
    body.appendChild(text);
  }
  const actions = document.createElement("div");
  actions.className = "actions";
  const last = history.length - 1;
  if (m.role === "assistant") {
    actions.appendChild(actionBtn(m.image ? "⬇ Download" : "Copy", m.image ? "download" : "copy", i));
    if (!m.image && featureOn("voice")) actions.appendChild(actionBtn("🔊 Listen", "speak", i));
    if (i === last) actions.appendChild(actionBtn("↻ Regenerate", "regen", i));
    if (window.OrbitAccount && OrbitAccount.canRate()) {
      [["👍", "fb-up", 1], ["👎", "fb-down", -1]].forEach(([label, act, val]) => {
        const b = actionBtn(label, act, i);
        b.classList.add("fb");
        b.title = val === 1 ? "Good answer" : "Bad answer";
        if (m.fb === val) b.classList.add("on");
        actions.appendChild(b);
      });
    }
  } else {
    const lastUser = history.map((x) => x.role).lastIndexOf("user");
    if (i === lastUser) actions.appendChild(actionBtn("✎ Edit", "edit", i));
  }
  if (actions.children.length) body.appendChild(actions);
  wrap.append(avatar, body);
  return wrap;
}

let DEFAULT_PLACEHOLDER = promptEl.placeholder;
function updatePlaceholder() {
  promptEl.placeholder = modelSelect.value === "pixo" ? "Describe the image you want…" : DEFAULT_PLACEHOLDER;
}

function renderChat() {
  updatePlaceholder();
  const chat = activeChat();
  messagesEl.innerHTML = "";
  if (!chat) return;
  welcome.classList.toggle("hidden", chat.history.length > 0 || state.busy);
  chat.history.forEach((m, i) => messagesEl.appendChild(buildMessage(m, i, chat.history)));

  const last = chat.history[chat.history.length - 1];
  const err = state.errors[chat.id];
  if (!state.busy && last && last.role === "user") {
    const row = document.createElement("div");
    row.className = "retry-row";
    if (err) {
      const t = document.createElement("div");
      t.className = "retry-text";
      t.textContent = err;
      row.appendChild(t);
    }
    row.appendChild(actionBtn("↻ Retry", "retry", chat.history.length - 1));
    messagesEl.appendChild(row);
  }
  chatEl.scrollTop = chatEl.scrollHeight;
}

function addLive(text = "Thinking…", skeleton = false) {
  welcome.classList.add("hidden");
  const wrap = document.createElement("div");
  wrap.className = "message assistant";
  wrap.innerHTML = '<div class="avatar">✦</div><div class="message-content"><div class="message-meta"></div><div class="md"><span class="thinking"></span></div></div>';
  wrap.querySelector(".thinking").textContent = text;
  if (skeleton) wrap.querySelector(".md").insertAdjacentHTML("beforeend", '<div class="img-skeleton"></div>');
  const meta = wrap.querySelector(".message-meta"), md = wrap.querySelector(".md");
  messagesEl.appendChild(wrap);
  chatEl.scrollTop = chatEl.scrollHeight;
  let raf = 0, pending = "";
  const figScope = new Map();
  const paint = () => {
    raf = 0;
    const nearBottom = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 140;
    let t = pending;
    if ((t.match(/```/g) || []).length % 2) t += "\n```"; // close an unfinished code block while streaming
    paintMarkdown(md, t, figScope);
    md.classList.add("streaming");
    if (nearBottom) chatEl.scrollTop = chatEl.scrollHeight;
  };
  return {
    setModel(m, note) { wrap.dataset.model = m; meta.textContent = modelName(m) + (note ? " · " + note : ""); },
    update(t) { pending = t; if (!raf) raf = requestAnimationFrame(paint); }
  };
}

function setBusy(value) {
  state.busy = value;
  const btn = $("sendBtn");
  btn.textContent = value ? "■" : "↑";
  btn.title = value ? "Stop generating" : "Send message";
  messagesEl.classList.toggle("busy", value);
}

/* ---------- sidebar (mobile drawer) ---------- */
function openSidebar() { document.querySelector(".sidebar").classList.add("open"); $("sidebarBackdrop").classList.remove("hidden"); }
function closeSidebar() { document.querySelector(".sidebar").classList.remove("open"); $("sidebarBackdrop").classList.add("hidden"); }
$("menuBtn").addEventListener("click", openSidebar);
$("sidebarBackdrop").addEventListener("click", closeSidebar);

chatListEl.addEventListener("click", (e) => {
  const del = e.target.closest("[data-del]");
  if (del) { deleteChat(del.dataset.del); return; }
  const item = e.target.closest(".chat-item");
  if (item) openChat(item.dataset.id);
});

/* ---------- settings ---------- */
function openSettings() { $("settingsModal").classList.remove("hidden"); }
function closeSettings() { $("settingsModal").classList.add("hidden"); }
$("settingsOpen").addEventListener("click", () => { closeSidebar(); fillSettingsInputs(); openSettings(); });
$("settingsClose").addEventListener("click", closeSettings);
function buildSettingsUI() {
  const ps = $("personaSelect");
  ps.innerHTML = "";
  Object.entries(PERSONAS).forEach(([id, p]) => ps.add(new Option(p.label, id)));
  ps.addEventListener("change", refreshPersonaUI);
}
function refreshPersonaUI() {
  const id = $("personaSelect").value;
  $("customPrompt").classList.toggle("hidden", id !== "custom");
  $("personaPreview").textContent = id === "custom" ? "" : PERSONAS[id].prompt;
}
function fillSettingsInputs() {
  $("personaSelect").value = state.settings.persona;
  $("customPrompt").value = state.settings.custom;
  $("autoFallback").checked = state.settings.autoFallback;
  $("autoCode").checked = state.settings.autoCode;
  $("voiceLang").value = state.settings.voiceLang;
  $("customCmds").value = state.settings.customCmds;
  $("autoRead").checked = state.settings.autoRead;
  $("autoSend").checked = state.settings.autoSend;
  $("voiceRate").value = state.settings.voiceRate;
  $("showPics").checked = state.settings.showPics;
  refreshPersonaUI();
}
$("saveKeys").addEventListener("click", () => {
  state.settings.persona = $("personaSelect").value;
  state.settings.custom = $("customPrompt").value;
  state.settings.autoFallback = $("autoFallback").checked;
  state.settings.autoCode = $("autoCode").checked;
  state.settings.showPics = $("showPics").checked;
  state.settings.voiceLang = $("voiceLang").value;
  state.settings.customCmds = $("customCmds").value;
  state.settings.autoRead = $("autoRead").checked;
  state.settings.autoSend = $("autoSend").checked;
  state.settings.voiceRate = $("voiceRate").value;
  if (!state.settings.autoRead) stopSpeaking();
  state.cooldown = {};
  saveSettings();
  closeSettings();
  showToast("Settings saved");
});

$("newChat").addEventListener("click", startNewChat);
$("clearChat").addEventListener("click", () => {
  const c = activeChat();
  if (!c || !c.history.length) return;
  stopIfBusy();
  dropChatFiles(c);
  c.history = [];
  c.title = "New chat";
  delete state.errors[c.id];
  persist(); renderSidebar(); renderChat();
});
$("modelSelect").addEventListener("change", () => {
  const c = activeChat();
  if (c) { c.model = modelSelect.value; persist(); }
  updatePlaceholder();
});

$("suggestions").addEventListener("click", (e) => {
  const btn = e.target.closest(".suggestion");
  if (btn) { promptEl.value = btn.textContent; promptEl.dispatchEvent(new Event("input")); promptEl.focus(); }
});

/* ---------- message actions (copy / regenerate / edit / retry) ---------- */
function copyText(text, btn) {
  text = OrbitImages.strip(text).trim();
  const done = () => { if (!btn) return; const old = btn.textContent; btn.textContent = "Copied ✓"; setTimeout(() => (btn.textContent = old), 1200); };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement("textarea");
  ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); done(); } catch (e) { /* ignore */ }
  ta.remove();
}

messagesEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn || state.busy) return;
  const chat = activeChat();
  const action = btn.dataset.action;
  const i = Number(btn.dataset.index);

  if (action === "copy-code") {
    const code = btn.closest(".code-block").querySelector("code").textContent;
    copyText(code, btn);
  } else if (action === "copy") {
    copyText(chat.history[i].content, btn);
  } else if (action === "speak") {
    speak(chat.history[i].content, btn);
  } else if (action === "download") {
    downloadImage(chat.history[i].image);
  } else if (action === "regen") {
    const wasImage = !!chat.history[i].image;
    chat.history = chat.history.slice(0, i); // drop the old answer
    persist(); generate({ image: wasImage });
  } else if (action === "fb-up" || action === "fb-down") {
    OrbitFeedback.rate(chat, i, action === "fb-up" ? 1 : -1);
    persist(); renderChat();
  } else if (action === "retry") {
    generate();
  } else if (action === "edit") {
    const edited = chat.history[i];
    promptEl.value = edited.display || (edited.attachments && edited.content === DEFAULT_ATTACH_TEXT ? "" : edited.content);
    state.pending = edited.attachments ? [...edited.attachments] : [];
    renderAttachBar();
    chat.history = chat.history.slice(0, i); // remove it and everything after
    chat.title = titleFrom(chat.history);
    delete state.errors[chat.id];
    persist(); renderSidebar(); renderChat();
    promptEl.dispatchEvent(new Event("input"));
    promptEl.focus();
  }
});

/* ---------- Coda: free model for hard coding tasks ---------- */
const CODA_PROMPT = "You are Coda, a senior software engineer and debugging expert. For hard problems: briefly restate the task, outline the approach (and time/space complexity when it matters), then give complete, runnable code in fenced blocks that name the language. Handle edge cases and add a short usage example or test. When debugging: find the root cause first, then show the smallest correct fix and explain why it works. State your assumptions instead of asking questions unless something truly blocks you. Prefer clear, idiomatic, secure code. No filler.";
const CODA_FALLBACK_MODELS = ["qwen/qwen3-coder:free", "cohere/north-mini-code:free", "recursive/flint-v1.0:free", "poolside/laguna-m.1:free", "nvidia/nemotron-3-ultra-550b-a55b:free", "openai/gpt-oss-120b:free"];
let codaCache = { at: 0, ids: [] };

/* Free models come and go on OpenRouter, so the current list is looked up and the best coding models are tried first. */
async function codaCandidates(signal) {
  if (codaCache.ids.length && Date.now() - codaCache.at < 30 * 60 * 1000) return codaCache.ids;
  let ids = [];
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", { signal });
    const data = await res.json();
    const score = (m) => {
      const id = m.id.toLowerCase();
      let sc = 0;
      if (/coder|code|devstral|codestral|laguna|flint|swe/.test(id)) sc += 100;
      if (/qwen3-coder/.test(id)) sc += 20;
      if (/(ultra|480b|550b|405b|253b|235b|120b|v4|k2|kimi|deepseek|glm|super)/.test(id)) sc += 40;
      sc += Math.min((m.context_length || 0) / 20000, 30);
      if (/(nano|small|tiny|\b[1-9]b\b|\b1[0-2]b\b)/.test(id) || /mini(?!-code)/.test(id)) sc -= 30;
      return sc;
    };
    ids = (data.data || [])
      .filter((m) => /:free$/.test(m.id) && !/(image|vision|audio|embed|lyria|tts|-vl)/i.test(m.id) &&
        (!m.architecture || !m.architecture.output_modalities || m.architecture.output_modalities.includes("text")))
      .sort((a, b) => score(b) - score(a))
      .slice(0, 5)
      .map((m) => m.id);
  } catch (e) { if (e.name === "AbortError") throw e; }
  ids = [...new Set(ids.concat(CODA_FALLBACK_MODELS))].slice(0, 7);
  codaCache = { at: Date.now(), ids };
  return ids;
}

async function callCoda(_key, messages, signal, _system, onToken) {
  const sys = CODA_PROMPT + identityNote() + MARKDOWN_NOTE +
    (effectivePersona() === "custom" && state.settings.custom.trim() ? `\n\nThe user's own instructions: ${state.settings.custom.trim()}` : "") + adminExtra();
  const plain = messages.map(({ role, content }) => ({ role, content }));
  let started = false;
  const tick = onToken ? (t) => { started = true; onToken(t); } : undefined;
  let lastErr = null;

  if (KeyPool.healthy("openrouter")) {
    const ids = await codaCandidates(signal);
    for (const id of ids.slice(0, 4)) {
      const orKey = KeyPool.pick("openrouter");
      try {
        const text = await callOpenAICompat({
          url: "https://openrouter.ai/api/v1/chat/completions",
          headers: { "Authorization": `Bearer ${orKey}`, "HTTP-Referer": location.href, "X-Title": "Orbit AI" },
          body: { model: id, messages: [{ role: "system", content: sys }, ...plain] },
          name: "Coda", hint: "The Broz (OpenRouter) key may be inactive. Please tell the administrator.", signal, onToken: tick
        });
        if (text && text.trim()) { state.lastCoda = id; return text; }
        lastErr = new Error(`Coda (${id}) returned an empty response.`);
      } catch (err) {
        if (err.name === "AbortError" || started) throw err; // can't switch mid-answer
        lastErr = err;
        if (KeyPool.classify(err) === "invalid") { // this key is rejected: rotate to the next one, or move on to Quin's key
          KeyPool.bad(orKey, 10 * 60 * 1000);
          if (!KeyPool.healthy("openrouter")) break;
        }
      }
    }
  }
  if (KeyPool.healthy("groq") || (!lastErr && KeyPool.list("groq").length)) {
    let gKey = "";
    const send = (extra) => callOpenAICompat({
      url: "https://api.groq.com/openai/v1/chat/completions",
      headers: { "Authorization": `Bearer ${gKey = KeyPool.pick("groq")}` },
      body: Object.assign({ model: MODEL_IDS.groq, messages: [{ role: "system", content: sys }, ...plain] }, extra),
      name: "Coda", hint: "The Quin (Groq) key may be inactive. Please tell the administrator.", signal, onToken: tick
    });
    try {
      const text = await send({ reasoning_effort: "high" });
      state.lastCoda = MODEL_IDS.groq;
      return text;
    } catch (err) {
      if (err.name === "AbortError" || started) throw err;
      if (KeyPool.classify(err) === "invalid") KeyPool.bad(gKey, 10 * 60 * 1000);
      if (Number(err.status) === 400 && KeyPool.classify(err) !== "invalid") { const text = await send({}); state.lastCoda = MODEL_IDS.groq; return text; }
      lastErr = err;
    }
  }
  const e = lastErr || new Error("Coda needs a Broz (OpenRouter) or Quin (Groq) key. Both are free.");
  e.recoverable = true; // let another model take over
  throw e;
}

/* Guess whether a message is a hard coding task (code pasted, errors, algorithms, "implement ...") */
function looksHardCoding(text) {
  const t = String(text || "");
  if (t.length < 25) return false;
  let score = 0;
  const codeLines = t.split("\n").filter((l) => /[{};]\s*$|^\s*(def |class |function |import |from .+ import|const |let |var |return |if \(|for \(|public |#include|SELECT |=>)/.test(l)).length;
  if (/```/.test(t) || codeLines >= 2) score += 2;
  if (/\b(algorithm|complexity|big-?o|optimi[sz]e|refactor|architecture|concurrency|race condition|deadlock|memory leak|dynamic programming|leetcode|data structure|implement|design pattern|recursion|multithread|async\/await|time complexity)\b/i.test(t)) score += 2;
  if (/\b(debug|bug|error|exception|traceback|stack ?trace|unit test|regex|sql query|compile|segfault|fix (this|my) code|write (a|an|the) (function|class|program|script|api|app|module)|undefined is not|null ?pointer|syntax error)\b/i.test(t)) score += 1;
  if (t.length > 200) score += 1;
  return score >= 3;
}

/* ---------- API calls ---------- */
// Turns the saved chat into a clean list of messages. Text files are pasted into the message for every model;
// images and PDFs are attached only for Winz (Gemini), the model that can read them.
async function buildMessages(history, withMedia) {
  const out = [];
  for (const m of history) {
    let content = m.content || "";
    const media = [];
    for (const a of m.attachments || []) {
      const rec = await getFile(a.id);
      if (a.kind === "text") {
        content += `\n\n[Attached file: ${a.name}]\n\`\`\`\n${rec ? rec.text : "(file no longer stored)"}\n\`\`\``;
      } else if (withMedia && rec && rec.blob) {
        media.push({ mime: rec.mime, data: await blobToBase64(rec.blob) });
      } else {
        content += `\n\n[Attached ${a.kind}: ${a.name}${rec ? "" : " (no longer stored)"}]`;
      }
    }
    const last = out[out.length - 1];
    if (last && last.role === m.role) { last.content += "\n\n" + content; last.media.push(...media); }
    else out.push({ role: m.role, content, media });
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

/* Reads an API reply and, on failure, throws the provider's real error message. */
async function readApi(response, name, keyHint) {
  const raw = await response.text();
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { /* not JSON */ }
  if (!response.ok) {
    const pick = (v) => (typeof v === "string" ? v : v && typeof v.message === "string" ? v.message : "");
    let msg = pick(data?.error) || pick(data?.message) || pick(data?.detail) || (data?.code ? String(data.code) : "") ||
      (raw && raw.length < 300 ? raw.trim() : "");
    msg = msg || "No details returned";
    if ([400, 401, 403].includes(response.status) && keyHint) msg += `\n\n${keyHint}`;
    const err = new Error(`${name} API error (${response.status}): ${msg}`);
    err.status = response.status;
    throw err;
  }
  if (!data) throw new Error(`${name} returned an unreadable reply.`);
  return data;
}

/* Reads a server-sent-events stream and calls onData(json) for every "data:" line. */
async function readSSE(response, onData) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") return;
      let obj;
      try { obj = JSON.parse(payload); } catch (e) { continue; }
      onData(obj);
    }
  }
}

// Model ids come from the admin panel (config/app). Auto-repair below may swap one for the current session only.
const MODEL_IDS = { groq: D.models.groq.modelId, gemini: D.models.gemini.modelId, openrouter: D.models.openrouter.modelId, pixo: D.models.pixo.modelId };

/* Shared caller for OpenAI-style chat APIs (Groq, OpenRouter). Streams when onToken is given. */
async function callOpenAICompat({ url, headers, body, name, hint, signal, onToken }) {
  const response = await fetch(url, {
    method: "POST", signal,
    headers: Object.assign({ "Content-Type": "application/json" }, headers),
    body: JSON.stringify(Object.assign({}, body, onToken ? { stream: true } : {}))
  });
  if (!onToken) {
    const data = await readApi(response, name, hint);
    return data.choices?.[0]?.message?.content || "";
  }
  if (!response.ok) await readApi(response, name, hint);
  let full = "";
  await readSSE(response, (o) => {
    if (o.error) {
      const e = new Error(`${name} API error: ${typeof o.error === "string" ? o.error : o.error.message || "stream error"}`);
      e.status = Number(o.error.code) || 500;
      throw e;
    }
    const t = o.choices?.[0]?.delta?.content;
    if (t) { full += t; onToken(full); }
  });
  return full;
}

async function callGroq(key, messages, signal, system, onToken) {
  // Groq: free tier, OpenAI-compatible. Key starts with gsk_ (console.groq.com/keys).
  const hint = key.startsWith("gsk_")
    ? "The Groq key may be inactive. Please tell the administrator."
    : "The Quin key is not a Groq key (it should start with gsk_). Please tell the administrator.";
  const send = (modelId) => callOpenAICompat({
    url: "https://api.groq.com/openai/v1/chat/completions",
    headers: { "Authorization": `Bearer ${key}` },
    body: { model: modelId, messages: [{ role: "system", content: system }, ...messages.map(({ role, content }) => ({ role, content }))] },
    name: "Quin", hint, signal, onToken
  });
  try {
    return await send(MODEL_IDS.groq);
  } catch (err) {
    // If the model was retired, look up a currently available chat model and retry once.
    if (err.name === "AbortError" || !/model/i.test(err.message) || !/(decommission|not found|does not exist|no longer|invalid)/i.test(err.message)) throw err;
    const list = await fetch("https://api.groq.com/openai/v1/models", { signal, headers: { "Authorization": `Bearer ${key}` } });
    const ids = ((await list.json()).data || []).map((m) => m.id)
      .filter((id) => !/(whisper|guard|safeguard|tts|orpheus|embed|compound|distil)/i.test(id));
    const pick = ["openai/gpt-oss-120b", "qwen/qwen3.6-27b", "openai/gpt-oss-20b"].find((id) => ids.includes(id)) || ids[0];
    if (!pick || pick === MODEL_IDS.groq) throw err;
    MODEL_IDS.groq = pick;
    return await send(pick);
  }
}

/* Finds the newest Gemini Flash model this key can use (older models get closed to new keys). */
async function pickGeminiModel(key, signal) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`, { signal });
  const data = await res.json();
  const names = (data.models || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent")).map((m) => String(m.name).replace(/^models\//, ""));
  const ver = (n) => { const m = n.match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/); return m ? parseFloat(m[1]) * 10 - (m[2] ? 1 : 0) : -1; };
  return names.filter((n) => ver(n) >= 0).sort((a, b) => ver(b) - ver(a))[0]
    || names.find((n) => /flash/.test(n) && !/(image|tts|live|audio|embed|preview|native)/.test(n)) || "";
}

async function callGemini(key, messages, signal, system, onToken) {
  const mediaSize = messages.reduce((n, m) => n + (m.media || []).reduce((k, x) => k + x.data.length, 0), 0);
  if (mediaSize > 18e6) {
    const e = new Error("The attachments are too large for one request (limit about 13 MB in total). Remove some files and try again.");
    e.noFallback = true;
    throw e;
  }
  const action = onToken ? "streamGenerateContent?alt=sse&" : "generateContent?";
  const urlFor = (id) => `https://generativelanguage.googleapis.com/v1beta/models/${id}:${action}key=${encodeURIComponent(key)}`;
  const doFetch = (id) => fetch(urlFor(id), {
    method: "POST", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign(
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: messages.map((m) => {
          const parts = [];
          if (m.content) parts.push({ text: m.content });
          (m.media || []).forEach((x) => parts.push({ inlineData: { mimeType: x.mime, data: x.data } }));
          return { role: m.role === "assistant" ? "model" : "user", parts: parts.length ? parts : [{ text: " " }] };
        })
      },
      geminiSafety().length ? { safetySettings: geminiSafety() } : {}
    ))
  });
  let response = await doFetch(MODEL_IDS.gemini);
  if (!response.ok && [400, 403, 404].includes(response.status)) {
    const why = await response.clone().text();
    if (response.status === 404 || (/model|no longer|not supported|not found|access/i.test(why) && !/api key/i.test(why))) {
      const alt = await pickGeminiModel(key, signal).catch(() => "");
      if (alt && alt !== MODEL_IDS.gemini) { MODEL_IDS.gemini = alt; response = await doFetch(alt); }
    }
  }
  const hint = key.startsWith("AIza")
    ? "The Gemini API key may be inactive or not allowed to use this model. Please tell the administrator."
    : "The Winz key is not a Google AI Studio key (it should start with AIza). Please tell the administrator.";
  const textOf = (d) => d.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  const blockedError = (why) => {
    const e = new Error(`Winz's safety filter stopped this response (${why}). Try rephrasing with more context about your goal.`);
    e.noFallback = true;
    return e;
  };

  if (!onToken) {
    const data = await readApi(response, "Winz", hint);
    const text = textOf(data);
    if (text) return text;
    const why = data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason;
    if (why && why !== "STOP") throw blockedError(why);
    return "";
  }
  if (!response.ok) await readApi(response, "Winz", hint);
  let full = "", blocked = "", finish = "";
  await readSSE(response, (o) => {
    const t = textOf(o);
    if (t) { full += t; onToken(full); }
    blocked = o.promptFeedback?.blockReason || blocked;
    finish = o.candidates?.[0]?.finishReason || finish;
  });
  if (!full && (blocked || (finish && finish !== "STOP"))) throw blockedError(blocked || finish);
  return full;
}

function callOpenRouter(key, messages, signal, system, onToken) {
  return callOpenAICompat({
    url: "https://openrouter.ai/api/v1/chat/completions",
    headers: { "Authorization": `Bearer ${key}`, "HTTP-Referer": location.href, "X-Title": "Orbit AI" },
    body: { model: MODEL_IDS.openrouter, messages: [{ role: "system", content: system }, ...messages.map(({ role, content }) => ({ role, content }))] },
    name: "Broz",
    hint: key.startsWith("sk-or-")
      ? "The OpenRouter key may be inactive or the model unavailable. Please tell the administrator."
      : "The Broz key is not an OpenRouter key (it should start with sk-or-). Please tell the administrator.",
    signal, onToken
  });
}

/* messages = [{role, content}, ...]. Streams when onToken(textSoFar) is given. Returns the full text. */
async function callProvider(model, _key, messages, signal, system, onToken) {
  const fn = model === "groq" ? callGroq : model === "gemini" ? callGemini : model === "coda" ? callCoda : callOpenRouter;
  const text = model === "coda"
    ? await callCoda(null, messages, signal, system, onToken)
    : await withKeyRetry(model, (key, tick) => fn(key, messages, signal, system, tick), onToken);
  if (!text || !text.trim()) {
    const e = new Error(`${modelName(model)} returned an empty response.`);
    e.recoverable = true;
    throw e;
  }
  return text;
}

/* Errors where trying another model makes sense: busy, rate limited, down, offline, or empty reply. */
function isRecoverable(err) {
  if (!err || err.name === "AbortError" || err.noFallback) return false;
  if (err.recoverable || err instanceof TypeError) return true;
  const st = Number(err.status);
  return st === 429 || st === 408 || st === 404 || st >= 500;
}

/* ---------- image generation (Pixo, via Pollinations) ---------- */
function imageUrl(img) {
  if (img.src) return img.src; // picture saved with the message (AI Horde)
  if (img.mode !== "pollinations" && img.mode !== "keyed") return "";
  const q = new URLSearchParams({ model: MODEL_IDS.pixo, width: img.w || 1024, height: img.h || 1024, seed: img.seed, nologo: "true" });
  if (state.keys.pollinations) q.set("key", state.keys.pollinations);
  return `https://gen.pollinations.ai/image/${encodeURIComponent(img.prompt)}?${q}`;
}

function loadImage(url, signal, ms = 120000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      fn(v);
    };
    const onAbort = () => { img.src = ""; finish(reject, new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { img.src = ""; finish(reject, new Error("The image took too long.")); }, ms);
    if (signal) signal.addEventListener("abort", onAbort);
    img.onload = () => finish(resolve, img);
    img.onerror = () => finish(reject, new Error("The image could not be loaded."));
    img.src = url;
  });
}

async function downloadImage(image) {
  const url = imageUrl(image);
  try {
    const blob = await (await fetch(url)).blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `orbit-image-${image.seed}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch (e) {
    window.open(url, "_blank", "noopener"); // fall back to opening it so you can save it
  }
}

const HORDE = "https://aihorde.net/api/v2";
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
});

/* AI Horde: free, community-run image generation. Works with no key (anonymous), but may queue for a while. */
async function hordeGenerate(prompt, signal, onNote, userKey) {
  const headers = { "Content-Type": "application/json", "apikey": userKey || "0000000000", "Client-Agent": "orbit-ai:1.0:orbit" };
  const json = async (res) => {
    let data = null;
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok) { const e = new Error(`AI Horde error (${res.status}): ${data?.message || "request failed"}`); e.status = res.status; throw e; }
    return data;
  };

  // choose a model that currently has workers online
  // Anonymous requests are limited to small pictures, so they use models that look good at 512px.
  const SD = [["Deliberate", "sd"], ["Dreamshaper", "sd"], ["Realistic Vision V6.0 B1", "sd"], ["stable_diffusion", "sd"]];
  const BIG = [["FLUX.1-Schnell fp8 (Compact)", "flux"], ["AlbedoBase XL (SDXL)", "xl"], ["SDXL 1.0", "xl"]];
  const PREFER = userKey ? BIG.concat(SD) : SD.concat(BIG);
  let model = null, family = "sd";
  try {
    const list = await json(await fetch(`${HORDE}/status/models?type=image`, { signal, headers: { "Client-Agent": headers["Client-Agent"] } }));
    const online = new Set(list.filter((m) => m.count > 0).map((m) => m.name));
    const hit = PREFER.find(([name]) => online.has(name));
    if (hit) { model = hit[0]; family = hit[1]; }
  } catch (e) { if (e.name === "AbortError") throw e; /* fall back to any model */ }

  const size = userKey ? 768 : 512;
  const params = family === "flux"
    ? { sampler_name: "k_euler", cfg_scale: 2, steps: 8 }
    : { sampler_name: "k_euler_a", cfg_scale: 7, steps: 25 };
  const body = {
    prompt: prompt.slice(0, 900),
    params: Object.assign({ width: size, height: size, n: 1, karras: true }, params),
    nsfw: false, censor_nsfw: true, trusted_workers: false, slow_workers: true, r2: false, shared: false
  };
  if (model) body.models = [model];

  const { id } = await json(await fetch(`${HORDE}/generate/async`, { method: "POST", signal, headers, body: JSON.stringify(body) }));
  const cancel = () => fetch(`${HORDE}/generate/status/${id}`, { method: "DELETE", headers }).catch(() => {});
  try {
    const started = Date.now();
    onNote("sending to the free queue…");
    for (;;) {
      await sleep(2500, signal);
      const check = await json(await fetch(`${HORDE}/generate/check/${id}`, { signal, headers: { "Client-Agent": headers["Client-Agent"] } }));
      if (check.faulted) throw new Error("AI Horde could not finish this image. Try again.");
      if (check.done) break;
      const wait = check.wait_time ? `about ${check.wait_time}s` : "waiting";
      onNote(check.processing ? "drawing…" : `in queue${check.queue_position ? " (#" + check.queue_position + ")" : ""}, ${wait}`);
      if (Date.now() - started > 6 * 60 * 1000) throw new Error("The free queue is too busy right now. Try again in a few minutes.");
    }
    const status = await json(await fetch(`${HORDE}/generate/status/${id}`, { signal, headers: { "Client-Agent": headers["Client-Agent"] } }));
    const gen = status.generations && status.generations[0];
    if (!gen || !gen.img) throw new Error("AI Horde returned no image.");
    if (gen.censored) throw new Error("The safety filter blocked that image. Try a different description.");
    const src = /^https?:/.test(gen.img) ? gen.img : `data:image/webp;base64,${gen.img}`;
    return { src, seed: Number(gen.seed) || 0, w: size, h: size, model: gen.model || model || "" };
  } catch (err) {
    if (err.name === "AbortError") cancel();
    throw err;
  }
}

const ENGINE_LABELS = { huggingface: "Hugging Face", pollinations: "Pollinations", horde: "AI Horde" };
const engineLabel = (id) => ENGINE_LABELS[id] || id;

/* Shrinks a picture to a compact webp data URL so it can be stored with the chat. */
function toSmallDataUrl(src, max = 768) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const r = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * r);
      c.height = Math.round(img.height * r);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      resolve({ src: c.toDataURL("image/webp", 0.85), w: c.width, h: c.height });
    };
    img.onerror = () => reject(new Error("The picture could not be read."));
    img.src = src;
  });
}

/* Hugging Face: FLUX.1-schnell, free monthly credits. Token starts with hf_ (huggingface.co/settings/tokens). */
async function hfGenerate(prompt, signal, token) {
  const model = cfgModels.hf || "black-forest-labs/FLUX.1-schnell";
  const hint = token.startsWith("hf_") ? "" : " (Hugging Face tokens start with hf_)";
  const headers = { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" };
  const fail = async (res) => {
    let d = null;
    try { d = await res.json(); } catch (e) { /* ignore */ }
    const msg = (typeof d?.error === "string" ? d.error : d?.error?.message) || d?.message || "request failed";
    const e = new Error(`Hugging Face error (${res.status}): ${msg}${hint}`);
    e.status = res.status;
    throw e;
  };
  const fromBlob = async (blob) => {
    const url = URL.createObjectURL(blob);
    try { return await toSmallDataUrl(url); } finally { URL.revokeObjectURL(url); }
  };
  // route 1: Hugging Face's own inference
  let res = await fetch(`https://router.huggingface.co/hf-inference/models/${model}`, {
    method: "POST", signal, headers,
    body: JSON.stringify({ inputs: prompt, parameters: { num_inference_steps: 4, width: 768, height: 768 } })
  });
  if (res.ok) {
    const blob = await res.blob();
    if (blob.type.startsWith("image/")) return Object.assign(await fromBlob(blob), { model });
  } else if (![400, 404, 422].includes(res.status)) {
    await fail(res); // key, credits or server problem: don't retry the same account on another route
  }
  // route 2: the same model served by Together through the Hugging Face router
  res = await fetch("https://router.huggingface.co/together/v1/images/generations", {
    method: "POST", signal, headers,
    body: JSON.stringify({ model, prompt, width: 768, height: 768, steps: 4, n: 1, response_format: "base64_json" })
  });
  if (!res.ok) await fail(res);
  const data = await res.json();
  const b64 = data.data && data.data[0] && data.data[0].b64_json;
  if (!b64) throw new Error("Hugging Face returned no image.");
  return Object.assign(await toSmallDataUrl(`data:image/jpeg;base64,${b64}`), { model });
}

/* Pollinations (keyed gen.pollinations.ai). Uses fetch so the real error (bad key, no pollen, limit) can be shown. */
async function pollinationsGenerate(prompt, signal, key, seed) {
  const build = (withModel) => {
    const q = new URLSearchParams({ width: 1024, height: 1024, seed, nologo: "true", key });
    if (withModel) q.set("model", MODEL_IDS.pixo);
    return `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?${q}`;
  };
  const explain = async (res) => {
    let msg = "";
    try {
      const t = await res.text();
      try { const d = JSON.parse(t); msg = (typeof d.error === "string" ? d.error : d.error?.message) || d.message || ""; } catch (e) { msg = t.slice(0, 160); }
    } catch (e) { /* ignore */ }
    let hint = "";
    if (res.status === 401) hint = key.startsWith("pk_")
      ? " Publishable (pk_) keys are limited and often rejected here. Create a secret sk_ key at enter.pollinations.ai/keys for your own use."
      : " Check that the key is correct and still active.";
    if (res.status === 402) hint = " You are out of free Pollen for now. Wait for it to refill, or use another engine.";
    const e = new Error(`Pollinations error (${res.status}): ${msg || "request failed"}.${hint}`);
    e.status = res.status;
    throw e;
  };
  let res;
  try {
    res = await fetch(build(true), { signal });
    if ([400, 404, 422].includes(res.status)) res = await fetch(build(false), { signal }); // model name not accepted: use the default
  } catch (err) {
    if (err.name === "AbortError") throw err;
    // The browser blocked reading the reply (network/CORS): show it through an <img> tag instead.
    const image = { prompt, seed, w: 1024, h: 1024, mode: "pollinations", engine: "pollinations" };
    await loadImage(imageUrl(image), signal);
    return image;
  }
  if (!res.ok) await explain(res);
  const blob = await res.blob();
  if (!blob.type.startsWith("image/")) throw new Error("Pollinations did not return an image.");
  const url = URL.createObjectURL(blob);
  try {
    const r = await toSmallDataUrl(url, 1024);
    return { prompt, seed, w: r.w, h: r.h, mode: "pollinations", src: r.src, engine: "pollinations" };
  } finally { URL.revokeObjectURL(url); }
}

/* Order the image engines: your choice first, then the rest. Engines that just hit a limit are skipped for 10 minutes. */
function imageEngineOrder() {
  const avail = [];
  if (state.keys.hf) avail.push("huggingface");
  if (state.keys.pollinations) avail.push("pollinations");
  avail.push("horde");
  const pref = state.remote.images.engine;
  const order = avail.includes(pref) ? [pref, ...avail.filter((e) => e !== pref)] : avail;
  const ready = order.filter((e) => !(state.cooldown[e] > Date.now()));
  return ready.length ? ready : order;
}

async function generateImage(chat, prompt) {
  prompt = String(prompt).trim().slice(0, 600);
  setBusy(true);
  renderChat();
  const live = addLive("Creating your image…", true);
  const controller = new AbortController();
  state.controller = controller;
  const seed = Math.floor(Math.random() * 1e9);
  const order = imageEngineOrder();
  const failed = [], reasons = [];
  let result = null, lastErr = null;
  const t0 = performance.now();
  for (const mode of order) {
    let usedKey = "";
    live.setModel("pixo", failed.length ? `${engineLabel(failed[failed.length - 1])} unavailable, trying ${engineLabel(mode)}…` : engineLabel(mode));
    try {
      if (mode === "huggingface") {
        usedKey = KeyPool.pick("hf");
        const r = await hfGenerate(prompt, controller.signal, usedKey);
        result = { prompt, seed, w: r.w, h: r.h, mode, src: r.src, engine: mode, model: r.model };
      } else if (mode === "pollinations") {
        usedKey = KeyPool.pick("pollinations");
        result = await pollinationsGenerate(prompt, controller.signal, usedKey, seed);
      } else {
        const r = await hordeGenerate(prompt, controller.signal, (note) => live.setModel("pixo", `${engineLabel(mode)}: ${note}`), KeyPool.pick("horde"));
        result = { prompt, seed: r.seed, w: r.w, h: r.h, mode, src: r.src, engine: mode, model: r.model };
      }
      break;
    } catch (err) {
      lastErr = err;
      if (err.name === "AbortError") break;
      failed.push(mode);
      reasons.push(`${engineLabel(mode)}: ${err.message}`);
      if ([401, 402, 403, 429].includes(err.status)) {
        // limit reached or key rejected: skip this one key, and skip the whole engine only when no other key is left
        const pool = mode === "huggingface" ? "hf" : mode === "pollinations" ? "pollinations" : "horde";
        KeyPool.bad(usedKey, 10 * 60 * 1000);
        if (!KeyPool.healthy(pool)) state.cooldown[mode] = Date.now() + 10 * 60 * 1000;
      }
    }
  }
  if (window.OrbitStats && !(lastErr && lastErr.name === "AbortError")) OrbitStats.attempt("pixo", !!result, performance.now() - t0);
  if (result) {
    chat.history.push({ role: "assistant", model: "pixo", content: `[Generated image: ${prompt}]`, image: result });
    chat.updatedAt = Date.now();
    if (failed.length) showToast(`${reasons[0].slice(0, 140)} — so ${engineLabel(result.engine)} drew it.`);
  } else {
    state.errors[chat.id] = lastErr && lastErr.name === "AbortError"
      ? "Stopped."
      : `Couldn't create the image.\n${reasons.join("\n")}\n\nPress Retry in a moment.`;
  }
  state.controller = null;
  setBusy(false);
  persist(); renderSidebar(); renderChat();
  promptEl.focus();
}

/* ---------- improve prompt ---------- */
async function improvePrompt() {
  if (!featureOn("improvePrompt")) return;
  const text = promptEl.value.trim();
  if (!text || state.busy) { if (!text) showToast("Type a message first, then tap ✨"); return; }
  const forImage = modelSelect.value === "pixo";
  const model = (forImage || modelSelect.value === "coda") ? availableTextModels()[0] : modelSelect.value;
  const key = model && state.keys[model];
  if (!key) { showToast(`✨ needs a chat model, and ${modelName(modelSelect.value)} isn't available right now.`); return; }
  const btn = $("improveBtn");
  btn.disabled = true; btn.textContent = "…";
  try {
    const meta = forImage
      ? `Rewrite the idea below as one vivid image-generation prompt: subject, setting, art style, lighting and composition, in under 60 words. Keep the original idea and invent nothing unrelated. Return ONLY the prompt.\n\nIdea:\n${text}`
      : `Rewrite the message below so an AI assistant can answer it well. Make the goal clear and specific, and add helpful structure: what is wanted, any context already stated, and the preferred format or level of detail. Keep the original intent. Do not invent facts, credentials or personal details about the user. Return ONLY the rewritten message.\n\nMessage:\n${text}`;
    const out = await callProvider(model, key, [{ role: "user", content: meta }], null, "You rewrite prompts to make them clearer and more specific.");
    promptEl.value = out.trim();
    promptEl.dispatchEvent(new Event("input"));
    promptEl.focus();
    showToast("Prompt improved. Review it, then send.");
  } catch (e) {
    showToast(`Couldn't improve prompt: ${e.message}`);
  } finally {
    btn.disabled = false; btn.textContent = "✨";
  }
}
$("improveBtn").addEventListener("click", improvePrompt);

/* ---------- generate (used by send, regenerate, retry) ---------- */
const FALLBACK_ORDER = ["groq", "gemini", "openrouter"];

async function generate(opts = {}) {
  const chat = activeChat();
  if (!chat || state.busy) return;
  const model = modelSelect.value;
  chat.model = model;
  delete state.errors[chat.id];
  // sign-in required / suspended / daily limit reached
  const blocked = window.OrbitAccount ? OrbitAccount.gate() : null;
  if (blocked) {
    state.errors[chat.id] = blocked;
    renderChat();
    if (voiceMode.on) voiceAfterReply("", new Error(blocked));
    return;
  }
  const lastUser = [...chat.history].reverse().find((m) => m.role === "user");
  const slash = lastUser && /^\/(image|img|imagine)\s+([\s\S]+)/i.exec(lastUser.content.trim());
  if (opts.image || model === "pixo" || slash) {
    const prompt = slash ? slash[2] : lastUser ? lastUser.content : "";
    if (window.OrbitAccount) OrbitAccount.count();
    return generateImage(chat, prompt);
  }
  stopSpeaking();
  const mediaNow = !!(lastUser && (lastUser.attachments || []).some((a) => a.kind !== "text"));
  const wantsCode = !mediaNow && model !== "pixo" && hasKey("coda") &&
    (model === "coda" || (lastUser && lastUser.force === "coda") ||
     (state.settings.autoCode && featureOn("autoCode") && lastUser && looksHardCoding(lastUser.content)));
  const useModel = mediaNow ? "gemini" : wantsCode ? "coda" : model;
  if (!hasKey(useModel)) {
    const msg = state.cfgStatus === "loading" ? "Still connecting to Orbit. Try again in a moment."
      : state.cfgStatus === "error" ? "Can't reach the app settings right now, so no model is available. Check your connection and reload."
      : mediaNow ? `${modelName("gemini")} reads images and PDFs, and it isn't available right now.`
      : `${modelName(useModel)} isn't available right now. Please pick another model.`;
    state.errors[chat.id] = msg;
    renderChat();
    if (voiceMode.on) { voiceAfterReply("", new Error(msg)); return; }
    showToast(msg);
    return;
  }
  if (window.OrbitAccount) OrbitAccount.count();
  if (mediaNow && model !== "gemini") showToast("Using Winz to read your attachment.");
  else if (wantsCode && model !== "coda") showToast("Using Coda for this coding task.");

  setBusy(true);
  renderChat();
  const live = addLive();
  const controller = new AbortController();
  state.controller = controller;

  const system = systemPrompt();
  const msgCache = {};
  const msgsFor = async (m) => {
    const k = m === "gemini" ? "media" : "plain";
    return msgCache[k] || (msgCache[k] = await buildMessages(chat.history, m === "gemini"));
  };
  const queue = [useModel];
  if (!mediaNow && state.settings.autoFallback && featureOn("autoFallback")) FALLBACK_ORDER.forEach((m) => { if (m !== useModel && hasKey(m)) queue.push(m); });

  let answer = null, answerModel = model, partial = "", lastErr = null;
  const tried = [], attempts = [];
  for (const m of queue) {
    live.setModel(m, tried.length ? `${modelName(tried[tried.length - 1])} was busy, trying ${modelName(m)}…` : "");
    const t0 = performance.now();
    try {
      answer = await callProvider(m, state.keys[m], await msgsFor(m), controller.signal, system, (t) => { partial = t; live.update(t); });
      answerModel = m;
      OrbitStats.attempt(m, true, performance.now() - t0);
      if (tried.length) OrbitStats.fallback();
      break;
    } catch (err) {
      lastErr = err;
      if (err.name !== "AbortError") { attempts.push({ m, msg: String(err.message || err) }); OrbitStats.attempt(m, false, 0); }
      if (partial || !isRecoverable(err)) break; // keep any text already received
      tried.push(m);
    }
  }

  const text = answer != null ? answer : partial;
  if (text) {
    const entry = { role: "assistant", content: text, model: answerModel };
    if (answerModel === "coda" && state.lastCoda) entry.sub = String(state.lastCoda).replace(/^.*\//, "").replace(/:free$/, "");
    if (answer != null && tried.length) entry.fallbackFrom = tried[0];
    chat.history.push(entry);
    chat.updatedAt = Date.now();
    if (entry.fallbackFrom) showToast(`${modelName(entry.fallbackFrom)} failed (${(attempts[0] ? attempts[0].msg : "busy").slice(0, 110)}), so ${modelName(answerModel)} answered.`);
    else if (answer == null && lastErr && lastErr.name !== "AbortError") showToast(`Reply was cut short: ${lastErr.message}`);
  } else if (lastErr) {
    state.errors[chat.id] = lastErr.name === "AbortError"
      ? "Stopped."
      : attempts.length > 1
        ? `Every model failed:\n${attempts.map((a) => `• ${modelName(a.m)}: ${a.msg.slice(0, 240)}`).join("\n")}`
        : `Error: ${lastErr.message}`;
  }
  state.controller = null;
  setBusy(false);
  persist(); renderSidebar(); renderChat();
  promptEl.focus();
  if (voiceMode.on) voiceAfterReply(text, lastErr);
  else if (state.settings.autoRead && featureOn("voice") && text) {
    const btn = [...messagesEl.querySelectorAll('[data-action="speak"]')].pop();
    speak(text, btn || null);
  }
}

/* ---------- slash commands ---------- */
const MODEL_ALIASES = { coda: "coda", code: "coda", coder: "coda", quin: "groq", groq: "groq", winz: "gemini", gemini: "gemini", broz: "openrouter", openrouter: "openrouter", pixo: "pixo", image: "pixo", images: "pixo" };

function customCommands() {
  if (!featureOn("customCommands")) return [];
  return String(state.settings.customCmds || "").split("\n").map((line) => {
    const m = line.match(/^\s*\/?([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!m) return null;
    const tpl = m[2].trim();
    return {
      name: m[1].toLowerCase(), args: "[text]", hint: "Your command", custom: true, kind: "prompt",
      build: (a) => (tpl.includes("{{input}}") ? tpl.replace(/\{\{input\}\}/g, a) : a ? `${tpl}\n\n${a}` : tpl)
    };
  }).filter(Boolean);
}

function chatAsMarkdown(chat) {
  const lines = [`# ${chat.title}`, ""];
  chat.history.forEach((m) => {
    const who = m.role === "user" ? "**You**" : `**${modelName(m.model)}**`;
    const body = m.image ? `[image: ${m.image.prompt}]` : (m.display || m.content);
    lines.push(`${who}\n\n${body}`, "");
  });
  return lines.join("\n");
}

const BUILTIN_COMMANDS = [
  { name: "image", args: "<idea>", hint: "Draw a picture with Pixo", kind: "insert" },
  { name: "code", args: "<coding task>", hint: "Send a hard coding task to Coda", kind: "prompt", force: "coda",
    build: (a) => (a ? a : null) },
  { name: "summarize", args: "[text]", hint: "Summarize text, or this chat", kind: "prompt",
    build: (a, c) => (a ? `Summarize the following in clear bullet points:\n\n${a}` : c.hasHistory ? "Summarize our conversation so far in a few clear bullet points." : null) },
  { name: "translate", args: "<language> [text]", hint: "Translate text or your last reply", kind: "prompt",
    build: (a, c) => {
      const m = a.match(/^(\S+)\s*([\s\S]*)$/);
      if (!m) return null;
      if (m[2]) return `Translate the following into ${m[1]}. Reply with only the translation:\n\n${m[2]}`;
      return c.hasAssistant ? `Translate your previous reply into ${m[1]}. Reply with only the translation.` : null;
    } },
  { name: "explain", args: "[text]", hint: "Explain simply", kind: "prompt",
    build: (a, c) => (a ? `Explain the following in simple words with an easy example:\n\n${a}` : c.hasAssistant ? "Explain your previous reply in simpler words, with an easy example." : null) },
  { name: "fix", args: "<code>", hint: "Find and fix bugs in code", kind: "prompt",
    build: (a) => (a ? `Find and fix the bugs in the following code. Show the corrected code, then briefly list what was wrong:\n\n${a}` : null) },
  { name: "rewrite", args: "<text>", hint: "Make writing clearer and better", kind: "prompt",
    build: (a) => (a ? `Rewrite the following to be clearer and better written, keeping the meaning. Return only the rewritten text:\n\n${a}` : null) },
  { name: "shorter", args: "", hint: "Make your last reply shorter", kind: "prompt",
    build: (a, c) => (c.hasAssistant ? "Make your previous reply much shorter while keeping the key points." : null) },
  { name: "continue", args: "", hint: "Keep going from your last reply", kind: "prompt",
    build: (a, c) => (c.hasAssistant ? "Continue from where your previous reply stopped." : null) },
  { name: "model", args: "<quin|winz|broz|pixo>", hint: "Switch model", kind: "action",
    run: (a) => {
      const id = MODEL_ALIASES[a.trim().toLowerCase()];
      if (id && ![...modelSelect.options].some((o) => o.value === id)) { showToast(`${modelName(id)} isn't available right now.`); return; }
      if (!id) { showToast("Use /model quin, winz, broz or pixo."); return; }
      modelSelect.value = id;
      modelSelect.dispatchEvent(new Event("change"));
      showToast(`Switched to ${modelName(id)}.`);
    } },
  { name: "voice", args: "", hint: "Start a spoken conversation", kind: "action", run: () => startVoiceMode() },
  { name: "new", args: "", hint: "Start a new chat", kind: "action", run: () => startNewChat() },
  { name: "clear", args: "", hint: "Clear this chat", kind: "action", run: () => { $("clearChat").click(); showToast("Chat cleared."); } },
  { name: "export", args: "", hint: "Download this chat as Markdown", kind: "action",
    run: () => {
      const c = activeChat();
      if (!c || !c.history.length) { showToast("Nothing to export yet."); return; }
      downloadBlob(new Blob([chatAsMarkdown(c)], { type: "text/markdown" }), `${c.title.replace(/[^\w-]+/g, "_").slice(0, 40) || "chat"}.md`);
    } },
  { name: "help", args: "", hint: "Show all commands", kind: "action",
    run: () => { promptEl.value = "/"; promptEl.dispatchEvent(new Event("input")); promptEl.focus(); } }
];
const allCommands = () => customCommands().concat(BUILTIN_COMMANDS);

/* Turns "/name rest" into { cmd, arg } when it is a known command, otherwise null. */
function parseCommand(text) {
  const m = text.match(/^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  const cmd = allCommands().find((c) => c.name === m[1].toLowerCase());
  return cmd ? { cmd, arg: (m[2] || "").trim() } : null;
}

let cmdItems = [], cmdIndex = 0, cmdDismissed = false;
function hideCmdMenu() { $("cmdMenu").classList.add("hidden"); cmdItems = []; }
function updateCmdMenu() {
  const v = promptEl.value;
  const m = v.match(/^\/([A-Za-z0-9_-]*)$/);
  if (!m || cmdDismissed) { hideCmdMenu(); return; }
  cmdItems = allCommands().filter((c) => c.name.startsWith(m[1].toLowerCase()));
  if (!cmdItems.length) { hideCmdMenu(); return; }
  cmdIndex = Math.min(cmdIndex, cmdItems.length - 1);
  const menu = $("cmdMenu");
  menu.innerHTML = "";
  cmdItems.forEach((c, i) => {
    const row = document.createElement("div");
    row.className = "cmd-item" + (i === cmdIndex ? " active" : "");
    row.dataset.i = i;
    const name = document.createElement("span");
    name.className = "cmd-name";
    name.textContent = "/" + c.name;
    const args = document.createElement("span");
    args.className = "cmd-args";
    args.textContent = c.args;
    const hint = document.createElement("span");
    hint.className = "cmd-hint";
    hint.textContent = c.hint;
    row.append(name, args, hint);
    menu.appendChild(row);
  });
  menu.classList.remove("hidden");
  const active = menu.querySelector(".active");
  if (active) active.scrollIntoView({ block: "nearest" });
}
function chooseCmd(c) {
  hideCmdMenu();
  if (!c.args) { promptEl.value = "/" + c.name; $("chatForm").requestSubmit(); } // nothing to type: run it
  else { promptEl.value = "/" + c.name + " "; promptEl.dispatchEvent(new Event("input")); promptEl.focus(); }
}
$("cmdMenu").addEventListener("mousedown", (e) => {
  e.preventDefault(); // keep the keyboard open
  const row = e.target.closest(".cmd-item");
  if (row && cmdItems[Number(row.dataset.i)]) chooseCmd(cmdItems[Number(row.dataset.i)]);
});
promptEl.addEventListener("input", () => { cmdDismissed = false; updateCmdMenu(); });
promptEl.addEventListener("blur", () => setTimeout(hideCmdMenu, 150));
promptEl.addEventListener("keydown", (e) => {
  if ($("cmdMenu").classList.contains("hidden") || !cmdItems.length) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    cmdIndex = (cmdIndex + (e.key === "ArrowDown" ? 1 : cmdItems.length - 1)) % cmdItems.length;
    updateCmdMenu();
  } else if (e.key === "Escape") {
    cmdDismissed = true; hideCmdMenu();
  } else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
    const c = cmdItems[cmdIndex];
    if (e.key === "Enter" && promptEl.value.trim() === "/" + c.name && !c.args) { hideCmdMenu(); return; } // exact: let Enter send it
    e.preventDefault();
    e.stopImmediatePropagation();
    chooseCmd(c);
  }
}, true);

/* ---------- voice conversation mode ---------- */
const voiceMode = { on: false, state: "idle", muted: false, rec: null, empty: 0, wake: null };
function voiceSet(st, text) {
  voiceMode.state = st;
  const orb = $("vmOrb");
  orb.className = "vm-orb " + st;
  $("vmStatus").textContent = { listening: "Listening…", thinking: "Thinking…", speaking: "Speaking… tap to interrupt", paused: "Paused — tap the orb to talk", idle: "" }[st] || "";
  if (text !== undefined) $("vmText").textContent = text;
}
function voiceStopRec() {
  const r = voiceMode.rec;
  voiceMode.rec = null;
  if (r) { r.onend = r.onresult = r.onerror = null; try { r.abort(); } catch (e) { /* ignore */ } }
}
function startVoiceMode() {
  if (!featureOn("voice")) { showToast("Voice conversation is turned off."); return; }
  if (!SpeechRec || !("speechSynthesis" in window)) { showToast("Voice conversation needs speech support. Try Chrome, Edge or Safari."); return; }
  if (modelSelect.value === "pixo") {
    const alt = availableTextModels()[0];
    if (!alt) { showToast("No chat model is available right now."); return; }
    modelSelect.value = alt;
    modelSelect.dispatchEvent(new Event("change"));
  } else if (!hasKey(modelSelect.value)) {
    showToast(`${modelName(modelSelect.value)} isn't available right now.`); return;
  }
  closeSidebar();
  voiceMode.on = true;
  voiceMode.muted = false;
  voiceMode.empty = 0;
  $("vmMute").textContent = "🎤 Mute";
  $("vmModel").textContent = `Talking with ${modelName(modelSelect.value)}`;
  $("voiceMode").classList.remove("hidden");
  document.body.classList.add("no-scroll");
  try { if (navigator.wakeLock) navigator.wakeLock.request("screen").then((w) => { voiceMode.wake = w; }, () => {}); } catch (e) { /* ignore */ }
  voiceListen();
}
function endVoiceMode() {
  voiceMode.on = false;
  voiceStopRec();
  stopSpeaking();
  stopIfBusy();
  $("voiceMode").classList.add("hidden");
  document.body.classList.remove("no-scroll");
  if (voiceMode.wake) { try { voiceMode.wake.release(); } catch (e) { /* ignore */ } voiceMode.wake = null; }
  voiceSet("idle", "");
}
function voiceListen() {
  if (!voiceMode.on || voiceMode.muted || state.busy) return;
  stopSpeaking();
  voiceStopRec();
  voiceSet("listening", "");
  const r = new SpeechRec();
  r.lang = voiceLang();
  r.interimResults = true;
  r.continuous = false;
  let heard = "";
  r.onresult = (e) => {
    heard = "";
    for (let i = 0; i < e.results.length; i++) heard += e.results[i][0].transcript;
    $("vmText").textContent = heard;
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      showToast("Microphone permission is blocked. Allow it in your browser settings. Voice also needs https or localhost.");
      endVoiceMode();
    } else if (e.error === "audio-capture") { showToast("No microphone found."); endVoiceMode(); }
  };
  r.onend = () => {
    if (!voiceMode.on || voiceMode.rec !== r) return;
    voiceMode.rec = null;
    const said = heard.trim();
    if (said) { voiceMode.empty = 0; voiceSend(said); return; }
    if (++voiceMode.empty >= 4) { voiceSet("paused", ""); return; } // nobody is talking: wait for a tap
    setTimeout(voiceListen, 250);
  };
  voiceMode.rec = r;
  try { r.start(); } catch (e) { voiceSet("paused", ""); }
}
function voiceSend(said) {
  if (/^(stop|end|exit|goodbye|bye)( the)?( conversation| voice| listening)?[.!]?$/i.test(said)) { endVoiceMode(); return; }
  voiceSet("thinking", said);
  promptEl.value = said;
  $("chatForm").requestSubmit();
}
// called by generate() when a reply (or an error) is ready
function voiceAfterReply(text, err) {
  if (!voiceMode.on) return;
  if (!text) {
    const stopped = err && err.name === "AbortError";
    voiceSet("paused", stopped ? "" : `Couldn't answer: ${err ? err.message : "no reply"}`);
    return;
  }
  voiceSet("speaking", text.length > 300 ? text.slice(0, 300) + "…" : text);
  speak(text, null, () => { if (voiceMode.on && voiceMode.state === "speaking") voiceListen(); });
}
$("vmOrb").addEventListener("click", () => {
  if (!voiceMode.on) return;
  voiceMode.muted = false;
  $("vmMute").textContent = "🎤 Mute";
  if (voiceMode.state === "speaking") { stopSpeaking(); voiceListen(); }
  else if (voiceMode.state === "thinking") { stopIfBusy(); setTimeout(voiceListen, 300); }
  else if (voiceMode.state === "listening") { const r = voiceMode.rec; if (r) { try { r.stop(); } catch (e) { /* ignore */ } } } // finish and send now
  else { voiceMode.empty = 0; voiceListen(); }
});
$("vmMute").addEventListener("click", () => {
  voiceMode.muted = !voiceMode.muted;
  $("vmMute").textContent = voiceMode.muted ? "🔇 Unmute" : "🎤 Mute";
  if (voiceMode.muted) { voiceStopRec(); if (voiceMode.state === "listening") voiceSet("paused", ""); }
  else if (voiceMode.state === "paused") { voiceMode.empty = 0; voiceListen(); }
});
$("vmEnd").addEventListener("click", endVoiceMode);
$("voiceBtn").addEventListener("click", startVoiceMode);
if (!SpeechRec || !("speechSynthesis" in window)) $("voiceBtn").classList.add("hidden");
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && voiceMode.on) endVoiceMode(); });

/* ---------- composer ---------- */
$("chatForm").addEventListener("submit", (event) => {
  event.preventDefault();
  if (state.busy) { stopIfBusy(); return; } // send button turns into Stop
  if (listening && recog) recog.stop();
  if (state.remote.maintenance.enabled) { showToast(state.remote.maintenance.message || "Under maintenance."); return; }
  const text = promptEl.value.trim();
  const atts = state.pending;
  if (!text && !atts.length) return;
  const maxChars = Number(state.remote.limits.maxMessageChars) || 0;
  if (maxChars && text.length > maxChars) { showToast(`Messages are limited to ${maxChars} characters (yours is ${text.length}).`); return; }
  hideCmdMenu();
  let expanded = null;
  const parsed = text.startsWith("/") ? parseCommand(text) : null;
  if (parsed && parsed.cmd.kind === "action") {
    promptEl.value = "";
    promptEl.style.height = "auto";
    parsed.cmd.run(parsed.arg);
    return;
  }
  if (parsed && parsed.cmd.kind === "prompt") {
    const chat0 = activeChat();
    expanded = parsed.cmd.build(parsed.arg, {
      hasHistory: chat0.history.length > 0,
      hasAssistant: chat0.history.some((m) => m.role === "assistant" && !m.image)
    });
    if (!expanded) { showToast(`Usage: /${parsed.cmd.name} ${parsed.cmd.args}`.trim()); return; }
  }
  if (atts.length && (modelSelect.value === "pixo" || /^\/(image|img|imagine)\s/i.test(text))) {
    showToast("Attachments work with chat models (Quin, Winz, Broz), not Pixo image mode.");
    return;
  }
  const chat = activeChat();
  const msg = { role: "user", content: expanded || text || DEFAULT_ATTACH_TEXT };
  if (expanded) msg.display = text; // the chat shows what you typed; the model gets the full request
  if (parsed && parsed.cmd.force) msg.force = parsed.cmd.force;
  if (atts.length) msg.attachments = atts;
  state.pending = [];
  renderAttachBar();
  chat.history.push(msg);
  if (chat.history.length === 1) chat.title = text ? titleFrom(chat.history) : atts[0].name;
  chat.updatedAt = Date.now();
  promptEl.value = "";
  promptEl.style.height = "auto";
  persist(); renderSidebar();
  generate();
});

promptEl.addEventListener("input", () => {
  promptEl.style.height = "auto";
  promptEl.style.height = `${Math.min(promptEl.scrollHeight, 150)}px`;
});
promptEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    if (!state.busy) $("chatForm").requestSubmit();
  }
});

/* ---------- start ---------- */
loadSettings();
buildSettingsUI();
fillSettingsInputs();
loadChats();
{
  const c = activeChat();
  if (c && [...modelSelect.options].some((o) => o.value === c.model)) modelSelect.value = c.model;
}
renderSidebar();
renderChat();

/* ---------- admin-controlled settings (live from Firebase) ---------- */
function setHidden(id, hidden) { const el = $(id); if (el) el.classList.toggle("hidden", !!hidden); }

function rebuildModelSelect() {
  const cfg = state.remote;
  const order = ["groq", "gemini", "openrouter", "coda", "pixo"].filter((m) => hasKey(m));
  const chat = activeChat();
  const current = modelSelect.value;
  modelSelect.innerHTML = "";
  if (state.cfgStatus === "loading") modelSelect.add(new Option("Loading…", ""));
  else if (!order.length) modelSelect.add(new Option("No models available", ""));
  order.forEach((m) => modelSelect.add(new Option(cfg.models[m].label || m, m)));
  modelSelect.disabled = !order.length;
  const want = [current, chat && chat.model, cfg.defaultModel].find((m) => m && order.includes(m)) || order[0] || "";
  modelSelect.value = want;
  updatePlaceholder();
}

function applyBranding() {
  const b = state.remote.branding;
  const app = b.appName || "Orbit AI";
  document.title = `${app} — Multi-model Chat`;
  $("brandName").textContent = app;
  $("brandNameMobile").textContent = app;
  $("creatorLine").textContent = b.creator ? `Created by ${b.creator}` : "";
  $("welcomeEyebrow").textContent = b.eyebrow;
  $("welcomeL1").textContent = b.welcomeLine1;
  $("welcomeL2").textContent = b.welcomeLine2;
  $("welcomeSub").textContent = b.welcomeSub;
  $("disclaimer").textContent = b.disclaimer;
  DEFAULT_PLACEHOLDER = `Message ${app}...`;
  const box = $("suggestions");
  box.innerHTML = "";
  (b.suggestions || []).filter((t) => String(t).trim()).slice(0, 8).forEach((t) => {
    const btn = document.createElement("button");
    btn.className = "suggestion";
    btn.textContent = t;
    box.appendChild(btn);
  });
}

function applyRemote(R) {
  state.cfgStatus = R.status;
  state.remote = R.config;
  state.keys = Object.assign({ groq: "", gemini: "", openrouter: "", pollinations: "", horde: "", hf: "" }, R.keys || {});
  const cfg = state.remote;
  Object.keys(cfg.models).forEach((m) => { MODEL_NAMES[m] = cfg.models[m].label || D.models[m].label; });
  ["groq", "gemini", "openrouter", "pixo"].forEach((m) => { MODEL_IDS[m] = cfg.models[m].modelId || D.models[m].modelId; });
  KeyPool.set(R.keyLists);
  state.cooldown = {};
  codaCache = null;

  applyBranding();
  rebuildModelSelect();

  // banners
  const err = $("cfgError");
  err.textContent = R.status === "error" ? R.error : "";
  err.classList.toggle("hidden", R.status !== "error");
  const an = $("announce");
  const showAn = cfg.announcement.enabled && cfg.announcement.text.trim();
  an.textContent = showAn ? cfg.announcement.text : "";
  an.className = "announce " + (["info", "warn", "good"].includes(cfg.announcement.level) ? cfg.announcement.level : "info") + (showAn ? "" : " hidden");
  const mt = cfg.maintenance.enabled;
  $("mtMsg").textContent = cfg.maintenance.message || "";
  $("mtTitle").textContent = "Be right back";
  setHidden("maintenance", !mt);
  document.body.classList.toggle("no-scroll", mt || voiceMode.on);
  if (mt) { stopIfBusy(); if (voiceMode.on) endVoiceMode(); }

  // feature switches
  const f = cfg.features;
  setHidden("attachBtn", !f.attachments);
  if (!f.attachments && state.pending.length) { state.pending.forEach((a) => delFile(a.id)); state.pending = []; renderAttachBar(); }
  setHidden("improveBtn", !f.improvePrompt);
  setHidden("micBtn", !f.voice || !SpeechRec);
  setHidden("voiceBtn", !f.voice || !SpeechRec || !("speechSynthesis" in window));
  if (!f.voice) { if (voiceMode.on) endVoiceMode(); stopSpeaking(); }
  setHidden("secVoice", !f.voice);
  setHidden("secCmds", !f.customCommands);
  setHidden("rowAutoCode", !f.autoCode || !modelOn("coda"));
  setHidden("rowAutoFallback", !f.autoFallback);
  setHidden("secStyle", !!(PERSONAS[cfg.ai.forcePersona] && cfg.ai.forcePersona !== "custom"));

  renderChat();
  if (window.OrbitAccount) OrbitAccount.onConfig();
}

window.OrbitRemote.onChange(applyRemote);
window.OrbitRemote.start();

/* v22: "jump to latest" button while reading older messages */
(function () {
  const btn = $("toLatest");
  if (!btn) return;
  const update = () => btn.classList.toggle("hidden", chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 260);
  chatEl.addEventListener("scroll", update, { passive: true });
  btn.addEventListener("click", () => chatEl.scrollTo({ top: chatEl.scrollHeight, behavior: "smooth" }));
  new MutationObserver(update).observe(messagesEl, { childList: true });
})();
