/* Orbit AI admin panel. Signs in with Firebase Auth, checks admins/<uid> in Firestore,
   then reads and writes config/app (settings) and config/keys (API keys). */
(function () {
  const $ = (id) => document.getElementById(id);
  const D = window.ORBIT_DEFAULTS;
  const KEY_FIELDS = window.ORBIT_KEY_FIELDS;

  if (!window.firebase) { document.body.innerHTML = '<p style="padding:30px;color:#f08a8a">Could not load Firebase. Check your internet connection and reload.</p>'; return; }
  firebase.initializeApp(window.ORBIT_FIREBASE);
  const auth = firebase.auth();
  const db = firebase.firestore();
  const appRef = db.collection("config").doc("app");
  const keysRef = db.collection("config").doc("keys");
  const FV = firebase.firestore.FieldValue;

  let user = null, cfg = window.OrbitMerge(D, {}), rawApp = {}, keys = {};
  const toList = window.OrbitKeyList;

  /* ---------- helpers ---------- */
  let toastTimer;
  function toast(msg, kind) {
    const t = $("toast");
    t.textContent = msg;
    t.className = "toast " + (kind || "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 4200);
  }
  const getPath = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
  function setPath(o, p, v) {
    const ks = p.split(".");
    let a = o;
    ks.slice(0, -1).forEach((k) => { a = a[k] = a[k] || {}; });
    a[ks[ks.length - 1]] = v;
  }
  function show(view) {
    ["viewLogin", "viewDenied", "viewPanel"].forEach((id) => $(id).classList.toggle("hidden", id !== view));
  }
  function friendly(e) {
    const c = e && e.code;
    if (c === "permission-denied") return "Permission denied. Publish the Firestore rules (Setup & rules tab) and make sure your UID is in the admins collection.";
    if (c === "auth/popup-closed-by-user" || c === "auth/cancelled-popup-request") return "";
    if (c === "auth/unauthorized-domain") return "This domain isn't authorized in Firebase. Add it under Authentication → Settings → Authorized domains.";
    if (c === "auth/operation-not-allowed") return "That sign-in method isn't enabled. Turn it on in Firebase console → Authentication → Sign-in method.";
    if (c === "auth/invalid-credential" || c === "auth/wrong-password" || c === "auth/user-not-found") return "Wrong email or password.";
    if (c === "auth/operation-not-supported-in-this-environment") return "Sign-in needs http(s) hosting. Open this page from Firebase Hosting or http://localhost, not from a file.";
    return (e && e.message) || String(e);
  }

  /* ---------- sign in / out ---------- */
  $("googleBtn").addEventListener("click", async () => {
    $("loginError").textContent = "";
    try { await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()); }
    catch (e) { $("loginError").textContent = friendly(e); }
  });
  $("emailForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("loginError").textContent = "";
    try { await auth.signInWithEmailAndPassword($("loginEmail").value.trim(), $("loginPass").value); }
    catch (err) { $("loginError").textContent = friendly(err); }
  });
  document.querySelectorAll(".signout").forEach((b) => b.addEventListener("click", () => auth.signOut()));
  $("copyUid").addEventListener("click", () => copy($("deniedUid").textContent));
  $("recheckBtn").addEventListener("click", () => checkAdmin());
  function copy(text) {
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast("Copied", "ok"), () => toast("Select the text and copy it manually.", "bad"));
  }

  auth.onAuthStateChanged((u) => {
    user = u;
    if (!u) { show("viewLogin"); return; }
    checkAdmin();
  });

  async function checkAdmin() {
    $("deniedError").textContent = "";
    try {
      const snap = await db.collection("admins").doc(user.uid).get();
      if (snap.exists) { await enterPanel(); return; }
    } catch (e) {
      if (e.code !== "permission-denied") $("deniedError").textContent = friendly(e);
    }
    $("deniedEmail").textContent = user.email || user.displayName || "your account";
    $("deniedUid").textContent = user.uid;
    show("viewDenied");
  }

  /* ---------- panel ---------- */
  let panelReady = false;
  async function enterPanel() {
    $("whoAmI").textContent = user.email || user.displayName || user.uid;
    show("viewPanel");
    if (!panelReady) { buildPanel(); panelReady = true; }
    await loadAll();
  }

  function buildPanel() {
    // safety selects
    const levels = [["default", "Google default"], ["BLOCK_NONE", "Block none"], ["BLOCK_ONLY_HIGH", "Block only high-risk"], ["BLOCK_MEDIUM_AND_ABOVE", "Block medium and above"], ["BLOCK_LOW_AND_ABOVE", "Block low and above (strictest)"]];
    document.querySelectorAll("select.safety").forEach((sel) => levels.forEach(([v, l]) => sel.add(new Option(l, v))));
    // nav
    const nav = $("nav"), mob = $("mobileNav");
    nav.querySelectorAll("button").forEach((b) => {
      b.addEventListener("click", () => openTab(b.dataset.tab));
      mob.add(new Option(b.textContent.trim(), b.dataset.tab));
    });
    mob.addEventListener("change", () => openTab(mob.value));
    // key rows
    buildKeyRows();
    // rules text
    fetch("firestore.rules").then((r) => r.text()).then((t) => { $("rulesText").textContent = t; }).catch(() => { $("rulesText").textContent = "Open firestore.rules in the project folder."; });
    $("copyRules").addEventListener("click", () => copy($("rulesText").textContent));
    // save buttons
    document.querySelectorAll('section.tab[data-save="app"] .save').forEach((btn) => btn.addEventListener("click", () => saveSection(btn.closest("section"), btn)));
    $("saveKeys").addEventListener("click", saveKeys);
    $("qaMaint").addEventListener("click", toggleMaintenance);
    $("addAdmin").addEventListener("click", addAdmin);
    $("exportBtn").addEventListener("click", exportBackup);
    $("importFile").addEventListener("change", importBackup);
    $("resetBtn").addEventListener("click", resetApp);
    $("usageRefresh").addEventListener("click", loadUsage);
    $("usageRange").addEventListener("change", loadUsage);
    $("usersRefresh").addEventListener("click", loadUsers);
    $("userSearch").addEventListener("input", renderUsers);
    $("fbRefresh").addEventListener("click", loadFeedback);
    $("fbFilter").addEventListener("change", loadFeedback);
  }

  function openTab(name) {
    document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    document.querySelectorAll("section.tab").forEach((s) => s.classList.toggle("hidden", s.dataset.tab !== name));
    $("mobileNav").value = name;
    if (name === "admins") loadAdmins();
    if (name === "usage") loadUsage();
    if (name === "users") loadUsers();
    if (name === "feedback") loadFeedback();
  }

  async function loadAll() {
    try {
      const [a, k] = await Promise.all([appRef.get(), keysRef.get()]);
      rawApp = a.exists ? a.data() : {};
      cfg = window.OrbitMerge(D, rawApp);
      keys = k.exists ? k.data() : {};
      fillForms(); fillKeys(); renderOverview();
    } catch (e) { toast(friendly(e), "bad"); }
  }

  /* ---------- settings forms (generic, driven by data-path) ---------- */
  function fillForms() {
    document.querySelectorAll("[data-path]").forEach((el) => {
      const v = getPath(cfg, el.dataset.path);
      if (el.type === "checkbox") el.checked = !!v;
      else if (el.dataset.type === "lines") el.value = Array.isArray(v) ? v.join("\n") : "";
      else el.value = v == null ? "" : v;
    });
  }
  function collect(section) {
    const out = {};
    section.querySelectorAll("[data-path]").forEach((el) => {
      let v;
      if (el.type === "checkbox") v = el.checked;
      else if (el.dataset.type === "number") v = Math.max(0, Number(el.value) || 0);
      else if (el.dataset.type === "lines") v = el.value.split("\n").map((x) => x.trim()).filter(Boolean);
      else v = el.value.trim();
      setPath(out, el.dataset.path, v);
    });
    return out;
  }
  async function saveSection(section, btn) {
    const patch = collect(section);
    // light validation
    if (patch.models) {
      for (const [id, m] of Object.entries(patch.models)) {
        if (!m.label) { toast(`Give every model a display name (${id} is empty).`, "bad"); return; }
        if ("modelId" in m && !m.modelId) { patch.models[id].modelId = D.models[id].modelId; }
      }
    }
    if (patch.limits && patch.limits.maxAttachments < 1) patch.limits.maxAttachments = 1;
    patch.updatedAt = FV.serverTimestamp();
    patch.updatedBy = user.email || user.uid;
    btn.disabled = true;
    try {
      await appRef.set(patch, { merge: true });
      toast("Saved. The app updates within a few seconds.", "ok");
      await loadAll();
    } catch (e) { toast(friendly(e), "bad"); }
    btn.disabled = false;
  }

  /* ---------- API keys ---------- */
  const KEY_INFO = {
    groq: { name: "Quin — Groq", hint: "Starts with gsk_ · console.groq.com/keys", ph: "gsk_..." },
    gemini: { name: "Winz — Google Gemini", hint: "Starts with AIza · aistudio.google.com/app/apikey", ph: "AIza..." },
    openrouter: { name: "Broz — OpenRouter (also powers Coda)", hint: "Starts with sk-or- · openrouter.ai/keys", ph: "sk-or-..." },
    hf: { name: "Pixo engine 1 — Hugging Face token", hint: "Starts with hf_ · huggingface.co/settings/tokens", ph: "hf_..." },
    pollinations: { name: "Pixo engine 2 — Pollinations", hint: "Use a secret sk_ key from enter.pollinations.ai", ph: "sk_..." },
    googleimg: { name: "Pictures in answers — Google Images (optional)", hint: "Google Custom Search API key, starts with AIza · console.cloud.google.com → enable Custom Search API. Also fill in the search engine ID in AI behaviour.", ph: "AIza..." },
    horde: { name: "Pixo engine 3 — AI Horde (optional)", hint: "Works without a key; a key gives a faster queue · aihorde.net/register", ph: "optional" }
  };
  function buildKeyRows() {
    const box = $("keyRows");
    box.innerHTML = "";
    KEY_FIELDS.forEach((f) => {
      const info = KEY_INFO[f];
      const row = document.createElement("div");
      row.className = "keyrow";
      row.innerHTML = '<div class="top"><span class="name"></span><span class="hint"></span></div><div class="inputs"><textarea class="keybox masked" rows="2" autocomplete="off" spellcheck="false" wrap="off"></textarea><div class="keybtns"><button type="button" class="btn small show">Show</button><button type="button" class="btn small test">Test</button><button type="button" class="btn small clear">Remove all</button></div></div><div class="count"></div><div class="res"></div>';
      row.querySelector(".name").textContent = info.name;
      row.querySelector(".hint").textContent = info.hint;
      const input = row.querySelector("textarea");
      input.placeholder = info.ph + "\n(one key per line — add several to rotate between them)";
      input.dataset.key = f;
      const updateCount = () => { const n = toList(input.value).length; row.querySelector(".count").textContent = n > 1 ? `${n} keys: requests are spread across them, and a key that hits its limit is skipped automatically.` : n === 1 ? "1 key" : ""; input.rows = Math.min(6, Math.max(2, n + 1)); };
      input.addEventListener("input", updateCount);
      input._update = updateCount;
      row.querySelector(".show").addEventListener("click", (e) => { input.classList.toggle("masked"); e.target.textContent = input.classList.contains("masked") ? "Show" : "Hide"; });
      row.querySelector(".clear").addEventListener("click", () => { input.value = ""; updateCount(); setRes(row, "Will be removed when you press Save keys.", ""); });
      row.querySelector(".test").addEventListener("click", async (e) => {
        const list = toList(input.value);
        if (!list.length) { setRes(row, "Type a key first.", "bad"); return; }
        e.target.disabled = true; setRes(row, "Checking…", "");
        const out = [];
        for (const k of list) out.push(await testKey(f, k));
        const msg = out.map((r, i) => (list.length > 1 ? `Key ${i + 1}: ` : "") + r.msg).join("  ·  ");
        setRes(row, msg, out.every((r) => r.ok) ? "ok" : out.some((r) => r.ok === false) ? "bad" : "");
        e.target.disabled = false;
      });
      box.appendChild(row);
    });
  }
  const setRes = (row, msg, cls) => { const r = row.querySelector(".res"); r.textContent = msg; r.className = "res " + cls; };
  function fillKeys() {
    document.querySelectorAll("#keyRows textarea[data-key]").forEach((i) => { i.value = toList(keys[i.dataset.key]).join("\n"); i._update(); });
  }
  async function saveKeys() {
    const patch = {};
    document.querySelectorAll("#keyRows textarea[data-key]").forEach((i) => {
      const f = i.dataset.key, list = toList(i.value);
      const had = toList(keys[f]);
      if (list.length) { if (JSON.stringify(list) !== JSON.stringify(had) || typeof keys[f] === "string") patch[f] = list; }
      else if (had.length) { patch[f] = FV.delete(); }
    });
    if (!Object.keys(patch).length) { toast("Nothing to change."); return; }
    patch.updatedAt = FV.serverTimestamp();
    patch.updatedBy = user.email || user.uid;
    $("saveKeys").disabled = true;
    try {
      await keysRef.set(patch, { merge: true });
      toast("Keys saved to Firebase.", "ok");
      await loadAll();
    } catch (e) { toast(friendly(e), "bad"); }
    $("saveKeys").disabled = false;
  }
  /* Best-effort live check. Some providers block browser requests, in which case the result says it couldn't tell. */
  async function testKey(f, key) {
    const tryFetch = async (url, opts, okFn) => {
      try {
        const r = await fetch(url, opts);
        if (r.ok) return { ok: true, msg: okFn ? await okFn(r) : "Key accepted ✓" };
        if (r.status === 401 || r.status === 403) return { ok: false, msg: "Rejected by the provider (" + r.status + "). Check the key." };
        if (r.status === 400) return { ok: false, msg: "Rejected by the provider (400). Check the key." };
        return { ok: null, msg: "Provider answered " + r.status + ". Couldn't tell if the key is valid." };
      } catch (e) { return { ok: null, msg: "Couldn't reach the provider from the browser (offline or blocked). The key may still be fine." }; }
    };
    if (f === "groq") return tryFetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: "Bearer " + key } }, async (r) => { const d = await r.json(); return `Key accepted ✓ (${(d.data || []).length} models visible)`; });
    if (f === "gemini") return tryFetch("https://generativelanguage.googleapis.com/v1beta/models?key=" + encodeURIComponent(key), {});
    if (f === "openrouter") return tryFetch("https://openrouter.ai/api/v1/auth/key", { headers: { Authorization: "Bearer " + key } });
    if (f === "hf") return tryFetch("https://huggingface.co/api/whoami-v2", { headers: { Authorization: "Bearer " + key } });
    if (f === "googleimg") { const cx = (document.querySelector('[data-path="answerImages.googleCx"]') || {}).value; if (!cx) return { ok: null, msg: "Fill in the search engine ID (AI behaviour tab) to test this key." }; return tryFetch("https://www.googleapis.com/customsearch/v1?searchType=image&num=1&q=cat&cx=" + encodeURIComponent(cx) + "&key=" + encodeURIComponent(key), {}, async (r) => { const d = await r.json(); return `Key accepted ✓ (${(d.items || []).length} result)`; }); }
    if (f === "horde") return tryFetch("https://aihorde.net/api/v2/find_user", { headers: { apikey: key } });
    return { ok: null, msg: "This key can't be tested from here. It is checked the first time an image is made." };
  }

  /* ---------- overview ---------- */
  function renderOverview() {
    const box = $("stats");
    box.innerHTML = "";
    const stat = (k, v, cls, s) => {
      const d = document.createElement("div");
      d.className = "stat";
      d.innerHTML = '<div class="k"></div><div class="v"></div><div class="s"></div>';
      d.children[0].textContent = k; d.children[1].textContent = v; d.children[1].className = "v " + (cls || ""); d.children[2].textContent = s || "";
      box.appendChild(d);
    };
    const has = (f) => toList(keys[f]).length;
    const m = cfg.models;
    stat("App status", cfg.maintenance.enabled ? "Maintenance" : "Live", cfg.maintenance.enabled ? "warn" : "ok", cfg.maintenance.enabled ? "Users see the maintenance screen" : "Users can chat");
    [["groq", "groq"], ["gemini", "gemini"], ["openrouter", "openrouter"]].forEach(([model, keyf]) => {
      const on = m[model].enabled, k = has(keyf);
      stat(m[model].label, on && k ? "Available" : !k ? "No key" : "Disabled", on && k ? "ok" : "bad", on && k ? `${m[model].modelId} · ${k} key${k > 1 ? "s" : ""}` : !k ? "Add a key in API keys" : "Switched off in Models");
    });
    const coda = m.coda.enabled && (has("openrouter") || has("groq"));
    stat(m.coda.label, coda ? "Available" : m.coda.enabled ? "No key" : "Disabled", coda ? "ok" : "bad", "Coding model, uses Broz/Quin key");
    stat(m.pixo.label, m.pixo.enabled ? "Available" : "Disabled", m.pixo.enabled ? "ok" : "bad", ["hf", "pollinations"].filter(has).length + " keyed engine(s) + AI Horde");
    stat("Sign-in", cfg.access.requireLogin ? "Required" : "Optional", cfg.access.requireLogin ? "ok" : "", cfg.access.requireLogin ? "Everyone is counted" : "Guests can chat but aren't counted");
    stat("Banner", cfg.announcement.enabled && cfg.announcement.text ? "Showing" : "Off", cfg.announcement.enabled ? "warn" : "");
    const off = Object.entries(cfg.features).filter(([, v]) => !v).map(([k]) => k);
    stat("Features off", String(off.length), off.length ? "warn" : "ok", off.join(", ") || "Everything on");
    $("qaMaint").textContent = cfg.maintenance.enabled ? "Turn maintenance OFF" : "Turn maintenance ON";
    const t = rawApp.updatedAt && rawApp.updatedAt.toDate ? rawApp.updatedAt.toDate().toLocaleString() : "";
    $("lastSaved").textContent = t ? `Settings last saved ${t}${rawApp.updatedBy ? " by " + rawApp.updatedBy : ""}.` : "Settings have not been saved yet, so the built-in defaults are in use.";
  }
  async function toggleMaintenance() {
    const on = !cfg.maintenance.enabled;
    if (on && !confirm("Turn maintenance mode ON? Nobody will be able to chat until you turn it off.")) return;
    try {
      await appRef.set({ maintenance: { enabled: on }, updatedAt: FV.serverTimestamp(), updatedBy: user.email || user.uid }, { merge: true });
      toast(on ? "Maintenance mode is ON." : "Maintenance mode is OFF.", "ok");
      await loadAll();
    } catch (e) { toast(friendly(e), "bad"); }
  }

  /* ---------- usage, users, feedback ---------- */
  const label = (id) => (cfg.models[id] && cfg.models[id].label) || id;
  const esc = (v) => String(v == null ? "" : v);
  const when = (ts) => (ts && ts.toDate ? ts.toDate() : null);
  function ago(d) {
    if (!d) return "never";
    const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + " h ago";
    if (s < 86400 * 30) return Math.floor(s / 86400) + " d ago";
    return d.toLocaleDateString();
  }
  const num = (v) => Number(v) || 0;
  function cell(tr, text, cls) { const td = document.createElement("td"); td.textContent = text; if (cls) td.className = cls; tr.appendChild(td); return td; }
  function headRow(table, cols) {
    table.innerHTML = "";
    const tr = document.createElement("tr");
    cols.forEach(([t, cls]) => { const th = document.createElement("th"); th.textContent = t; if (cls) th.className = cls; tr.appendChild(th); });
    const head = document.createElement("thead"); head.appendChild(tr); table.appendChild(head);
    const body = document.createElement("tbody"); table.appendChild(body);
    return body;
  }

  async function loadUsage() {
    $("usageGuestNote").classList.toggle("hidden", !!cfg.access.requireLogin);
    const days = Number($("usageRange").value) || 14;
    const list = [];
    for (let i = days - 1; i >= 0; i--) { const d = new Date(); d.setUTCDate(d.getUTCDate() - i); list.push(d.toISOString().slice(0, 10)); }
    let snaps;
    try { snaps = await Promise.all(list.map((day) => db.collection("stats").doc(day).get())); }
    catch (e) { toast(friendly(e), "bad"); return; }
    const rows = snaps.map((s, i) => ({ day: list[i], d: s.exists ? s.data() : {} }));
    const sum = (k) => rows.reduce((n, r) => n + num(r.d[k]), 0);
    const today = rows[rows.length - 1].d;

    // tiles
    const tiles = $("usageTiles");
    tiles.innerHTML = "";
    const tile = (k, v, cls, s) => {
      const d = document.createElement("div");
      d.className = "stat";
      d.innerHTML = '<div class="k"></div><div class="v"></div><div class="s"></div>';
      d.children[0].textContent = k; d.children[1].textContent = v; d.children[1].className = "v " + (cls || ""); d.children[2].textContent = s || "";
      tiles.appendChild(d);
    };
    const ok = sum("ok"), err = sum("errors");
    tile("Messages", String(sum("msgs")), "", `${num(today.msgs)} today`);
    tile("Active users", String(num(today.activeUsers)), "", `today · ${sum("activeUsers")} user-days in period`);
    tile("Answers OK", ok + err ? Math.round((ok / (ok + err)) * 100) + "%" : "—", ok + err && ok / (ok + err) < 0.9 ? "warn" : "ok", `${err} failed attempt${err === 1 ? "" : "s"}`);
    tile("Fallbacks", String(sum("fallbacks")), sum("fallbacks") ? "warn" : "", "answered by a backup model");
    tile("Key switches", String(rows.reduce((n, r) => n + Object.values(r.d.keySwitches || {}).reduce((a, b) => a + num(b), 0), 0)), "", "a key hit its limit or was rejected");
    const up = sum("up"), down = sum("down");
    tile("Ratings", up + down ? `${up} 👍  ${down} 👎` : "None yet", down > up ? "bad" : up ? "ok" : "", up + down ? Math.round((up / (up + down)) * 100) + "% positive" : "");

    // chart
    const chart = $("usageChart");
    chart.innerHTML = "";
    const max = Math.max(1, ...rows.map((r) => num(r.d.msgs)));
    rows.forEach((r) => {
      const n = num(r.d.msgs);
      const col = document.createElement("div"); col.className = "col"; col.title = `${r.day}: ${n} messages`;
      const val = document.createElement("div"); val.className = "val"; val.textContent = n || "";
      const bar = document.createElement("div"); bar.className = "bar" + (n ? "" : " zero"); bar.style.height = Math.max(2, (n / max) * 120) + "px";
      const lbl = document.createElement("div"); lbl.className = "lbl"; lbl.textContent = r.day.slice(5);
      col.append(val, bar, lbl); chart.appendChild(col);
    });

    // by model
    const agg = {};
    rows.forEach((r) => Object.entries(r.d.byModel || {}).forEach(([m, v]) => {
      const a = (agg[m] = agg[m] || { n: 0, err: 0, ms: 0, up: 0, down: 0 });
      ["n", "err", "ms", "up", "down"].forEach((k) => { a[k] += num(v[k]); });
    }));
    const body = headRow($("usageTable"), [["Model"], ["Answers", "num"], ["Failed", "num"], ["Avg speed", "num"], ["👍", "num"], ["👎", "num"], ["Positive", "num"]]);
    const ids = Object.keys(agg).sort((a, b) => agg[b].n - agg[a].n);
    if (!ids.length) { const tr = document.createElement("tr"); const td = cell(tr, "No usage recorded in this period yet.", "sub"); td.colSpan = 7; body.appendChild(tr); }
    ids.forEach((m) => {
      const a = agg[m], tr = document.createElement("tr");
      cell(tr, label(m));
      cell(tr, a.n, "num"); cell(tr, a.err, "num");
      cell(tr, a.n ? (a.ms / a.n / 1000).toFixed(1) + " s" : "—", "num");
      cell(tr, a.up, "num"); cell(tr, a.down, "num");
      cell(tr, a.up + a.down ? Math.round((a.up / (a.up + a.down)) * 100) + "%" : "—", "num");
      body.appendChild(tr);
    });
    const ks = {};
    rows.forEach((r) => Object.entries(r.d.keySwitches || {}).forEach(([p, v]) => { ks[p] = (ks[p] || 0) + num(v); }));
    $("usageKeys").textContent = Object.keys(ks).length ? "Key switches by provider: " + Object.entries(ks).map(([p, v]) => `${p} ${v}`).join(", ") + ". Many switches on one provider usually means its free tier is too small: add more keys." : "";
  }

  let usersCache = [];
  async function loadUsers() {
    $("userCount").textContent = "Loading…";
    try {
      const snap = await db.collection("users").orderBy("lastSeen", "desc").limit(300).get();
      usersCache = [];
      snap.forEach((d) => usersCache.push(Object.assign({ id: d.id }, d.data())));
      renderUsers();
    } catch (e) { $("userCount").textContent = ""; toast(friendly(e), "bad"); }
  }
  function localDay() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
  function renderUsers() {
    const q = $("userSearch").value.trim().toLowerCase();
    const list = usersCache.filter((u) => !q || `${u.name || ""} ${u.email || ""}`.toLowerCase().includes(q));
    $("userCount").textContent = `${list.length} of ${usersCache.length} users`;
    const body = headRow($("userTable"), [["User"], ["Last seen"], ["Today", "num"], ["Total", "num"], ["Daily limit", "num"], ["Status"], [""]]);
    if (!list.length) { const tr = document.createElement("tr"); const td = cell(tr, usersCache.length ? "No match." : "Nobody has signed in yet.", "sub"); td.colSpan = 7; body.appendChild(tr); }
    list.forEach((u) => {
      const tr = document.createElement("tr");
      const t = document.createElement("td");
      const n = document.createElement("div"); n.textContent = u.name || (u.email || "").split("@")[0] || "(no name)"; n.style.fontWeight = "600";
      const e = document.createElement("div"); e.className = "sub"; e.textContent = u.email || u.id;
      t.append(n, e); tr.appendChild(t);
      cell(tr, ago(when(u.lastSeen)));
      cell(tr, u.lastDay === localDay() ? num(u.todayCount) : 0, "num");
      cell(tr, num(u.totalMessages), "num");
      cell(tr, typeof u.dailyLimit === "number" ? (u.dailyLimit === 0 ? "unlimited" : u.dailyLimit) : "default", "num");
      const st = document.createElement("td");
      const pill = document.createElement("span"); pill.className = "pill" + (u.banned ? " bad" : ""); pill.textContent = u.banned ? "Suspended" : "Active";
      st.appendChild(pill);
      if (u.banned && u.banNote) { const s = document.createElement("div"); s.className = "sub"; s.textContent = u.banNote; st.appendChild(s); }
      tr.appendChild(st);
      const ac = document.createElement("td"); const box = document.createElement("div"); box.className = "acts";
      const b1 = document.createElement("button"); b1.className = "btn small" + (u.banned ? "" : " danger"); b1.textContent = u.banned ? "Reinstate" : "Suspend";
      b1.addEventListener("click", () => setBan(u));
      const b2 = document.createElement("button"); b2.className = "btn small"; b2.textContent = "Limit";
      b2.addEventListener("click", () => setLimit(u));
      box.append(b1, b2); ac.appendChild(box); tr.appendChild(ac);
      body.appendChild(tr);
    });
  }
  async function updateUser(u, patch, msg) {
    try { await db.collection("users").doc(u.id).set(patch, { merge: true }); toast(msg, "ok"); await loadUsers(); }
    catch (e) { toast(friendly(e), "bad"); }
  }
  function setBan(u) {
    const who = u.email || u.name || u.id;
    if (u.banned) { if (confirm(`Reinstate ${who}?`)) updateUser(u, { banned: false, banNote: FV.delete() }, "Reinstated."); return; }
    const note = prompt(`Suspend ${who}?\n\nOptional message shown to them (leave empty for none):`, "");
    if (note === null) return;
    updateUser(u, { banned: true, banNote: note.trim().slice(0, 200) }, "Suspended. They are blocked within a few seconds.");
  }
  function setLimit(u) {
    const cur = typeof u.dailyLimit === "number" ? String(u.dailyLimit) : "";
    const v = prompt(`Messages per day for ${u.email || u.name || u.id}\n\nLeave empty to use the default (${cfg.limits.dailyMessages || "unlimited"}). Enter 0 for unlimited.`, cur);
    if (v === null) return;
    if (v.trim() === "") { updateUser(u, { dailyLimit: FV.delete() }, "Back to the default limit."); return; }
    const n = Math.floor(Number(v));
    if (!(n >= 0)) { toast("Enter a number, 0 or more.", "bad"); return; }
    updateUser(u, { dailyLimit: n }, "Limit saved.");
  }

  async function loadFeedback() {
    $("fbCount").textContent = "Loading…";
    try {
      const snap = await db.collection("feedback").orderBy("createdAt", "desc").limit(200).get();
      const want = Number($("fbFilter").value);
      const items = [];
      snap.forEach((d) => { const x = d.data(); if (!want || x.rating === want) items.push(Object.assign({ id: d.id }, x)); });
      $("fbCount").textContent = `${items.length} shown`;
      const box = $("fbList");
      box.innerHTML = "";
      if (!items.length) { const p = document.createElement("p"); p.className = "muted"; p.textContent = "Nothing here yet."; box.appendChild(p); return; }
      items.forEach((x) => {
        const card = document.createElement("div"); card.className = "fb-item";
        const hd = document.createElement("div"); hd.className = "hd";
        const l = document.createElement("span");
        const b = document.createElement("b"); b.textContent = `${x.rating === 1 ? "👍" : "👎"} ${label(x.model)}${x.sub ? " · " + x.sub : ""}`;
        l.append(b, document.createTextNode(` · ${ago(when(x.createdAt))} · user ${String(x.uid || "").slice(0, 6)}…`));
        const del = document.createElement("button"); del.className = "btn small"; del.textContent = "Delete";
        del.addEventListener("click", async () => {
          if (!confirm("Delete this feedback?")) return;
          try { await db.collection("feedback").doc(x.id).delete(); card.remove(); } catch (e) { toast(friendly(e), "bad"); }
        });
        hd.append(l, del);
        const p1 = document.createElement("div"); p1.className = "lab"; p1.textContent = "USER ASKED";
        const t1 = document.createElement("div"); t1.className = "txt"; t1.textContent = esc(x.prompt) || "—";
        const p2 = document.createElement("div"); p2.className = "lab"; p2.textContent = "ANSWER (START)";
        const t2 = document.createElement("div"); t2.className = "txt"; t2.textContent = esc(x.reply) || "—";
        card.append(hd, p1, t1, p2, t2);
        box.appendChild(card);
      });
    } catch (e) { $("fbCount").textContent = ""; toast(friendly(e), "bad"); }
  }

  /* ---------- admins ---------- */
  async function loadAdmins() {
    const box = $("adminList");
    box.textContent = "Loading…";
    try {
      const snap = await db.collection("admins").get();
      box.innerHTML = "";
      snap.forEach((d) => {
        const row = document.createElement("div");
        row.className = "adminrow";
        const info = document.createElement("div");
        const note = d.data().note || d.data().email || "";
        const b = document.createElement("b");
        b.textContent = note || "Admin";
        if (d.id === user.uid) b.textContent += " (you)";
        const c = document.createElement("div");
        c.className = "muted small";
        c.textContent = d.id;
        info.append(b, c);
        row.appendChild(info);
        if (d.id !== user.uid) {
          const rm = document.createElement("button");
          rm.className = "btn small danger";
          rm.textContent = "Remove";
          rm.addEventListener("click", async () => {
            if (!confirm("Remove this admin?")) return;
            try { await db.collection("admins").doc(d.id).delete(); toast("Removed.", "ok"); loadAdmins(); } catch (e) { toast(friendly(e), "bad"); }
          });
          row.appendChild(rm);
        }
        box.appendChild(row);
      });
      if (!box.children.length) box.textContent = "No admins found.";
    } catch (e) { box.textContent = friendly(e); }
  }
  async function addAdmin() {
    const uid = $("newAdminUid").value.trim();
    if (!/^[A-Za-z0-9_-]{10,128}$/.test(uid)) { toast("That doesn't look like a Firebase UID.", "bad"); return; }
    try {
      await db.collection("admins").doc(uid).set({ note: $("newAdminNote").value.trim(), addedBy: user.email || user.uid, addedAt: FV.serverTimestamp() });
      $("newAdminUid").value = ""; $("newAdminNote").value = "";
      toast("Admin added.", "ok"); loadAdmins();
    } catch (e) { toast(friendly(e), "bad"); }
  }

  /* ---------- backup / reset ---------- */
  function exportBackup() {
    const out = { orbitBackup: 1, app: JSON.parse(JSON.stringify(rawApp, (k, v) => (k === "updatedAt" ? undefined : v))) };
    if ($("exportKeys").checked) { out.keys = {}; KEY_FIELDS.forEach((f) => { const l = toList(keys[f]); if (l.length) out.keys[f] = l; }); }
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "orbit-settings-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
  async function importBackup() {
    const f = $("importFile").files[0];
    $("importFile").value = "";
    if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!d || d.orbitBackup !== 1) throw new Error("That is not an Orbit backup file.");
      if (!confirm("Import these settings" + (d.keys ? " and API keys" : "") + "? They will be merged over the current ones.")) return;
      const meta = { updatedAt: FV.serverTimestamp(), updatedBy: user.email || user.uid };
      if (d.app && typeof d.app === "object") { const a = Object.assign({}, d.app); delete a.updatedBy; await appRef.set(Object.assign(a, meta), { merge: true }); }
      if (d.keys && typeof d.keys === "object") {
        const k = {}; KEY_FIELDS.forEach((x) => { const l = toList(d.keys[x]); if (l.length) k[x] = l; });
        if (Object.keys(k).length) await keysRef.set(Object.assign(k, meta), { merge: true });
      }
      toast("Imported.", "ok"); await loadAll();
    } catch (e) { toast(friendly(e), "bad"); }
  }
  async function resetApp() {
    if (!confirm("Reset ALL app settings to the built-in defaults? API keys are kept.")) return;
    try { await appRef.delete(); toast("Settings reset.", "ok"); await loadAll(); } catch (e) { toast(friendly(e), "bad"); }
  }
})();
