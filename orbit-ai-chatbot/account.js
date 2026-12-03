/* Orbit AI — accounts, cloud chats, daily limits, bans, usage statistics and feedback.
   Loaded after app.js and uses its globals (state, persist, renderChat ...).
   Firestore layout:
     users/{uid}                 profile + counters (admins set banned / banNote / dailyLimit)
     users/{uid}/chats/{chatId}  private cloud copy of each chat (only the owner can read it)
     stats/{YYYY-MM-DD}          daily counters for the admin dashboard
     feedback/{uid_chat_index}   thumbs up/down on answers */
(function () {
  const A = (window.OrbitAccount = { user: null, profile: null, ready: false });
  const S = (window.OrbitStats = { attempt() {}, message() {}, fallback() {}, keySwitch() {}, rate() {}, flush() {} });
  const C = (window.OrbitCloud = { queueSave() {}, remove() {} });

  if (!window.firebase || !firebase.auth || !firebase.apps.length) {
    // Firebase did not load (offline). The app keeps working as a guest and shows its own settings error.
    A.ready = true;
    A.gate = () => (state.remote.access.requireLogin ? "Sign-in is unavailable right now. Check your connection and reload." : null);
    A.count = () => {};
    A.canRate = () => false;
    A.onConfig = () => {};
    return;
  }

  const auth = firebase.auth();
  const db = firebase.firestore();
  const FV = firebase.firestore.FieldValue;
  const $ = (id) => document.getElementById(id);
  const cfg = () => state.remote;
  const pad = (n) => String(n).padStart(2, "0");
  const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const utcDay = () => new Date().toISOString().slice(0, 10);
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };

  let userRef = null, unsubProfile = null, unsubChats = null;

  /* ============================== sign in / out ============================== */
  function friendly(e) {
    const c = e && e.code;
    if (c === "auth/popup-closed-by-user" || c === "auth/cancelled-popup-request") return "";
    if (c === "auth/unauthorized-domain") return "This website's address isn't allowed for sign-in yet. The administrator must add it in Firebase → Authentication → Settings → Authorized domains.";
    if (c === "auth/operation-not-allowed") return "That sign-in method isn't turned on yet. The administrator must enable it in Firebase → Authentication.";
    if (c === "auth/invalid-credential" || c === "auth/wrong-password" || c === "auth/user-not-found") return "Wrong email or password.";
    if (c === "auth/email-already-in-use") return "That email already has an account. Try signing in instead.";
    if (c === "auth/weak-password") return "Choose a password with at least 6 characters.";
    if (c === "auth/invalid-email") return "That email address doesn't look right.";
    if (c === "auth/too-many-requests") return "Too many attempts. Wait a few minutes and try again.";
    if (c === "auth/network-request-failed") return "Couldn't reach the sign-in service. Check your connection.";
    if (c === "auth/operation-not-supported-in-this-environment") return "Sign-in needs the app to be opened from a website address, not from a file.";
    return (e && e.message) || "Something went wrong. Please try again.";
  }

  let authMode = "in"; // in | up
  let gateMode = false;
  function setAuthMode(m) {
    authMode = m;
    $("authSubmit").textContent = m === "in" ? "Sign in" : "Create account";
    $("authTitle").textContent = m === "in" ? "Sign in" : "Create account";
    $("authSwitch").textContent = m === "in" ? "New here? Create an account" : "Have an account? Sign in";
    $("authPass").autocomplete = m === "in" ? "current-password" : "new-password";
    $("authError").textContent = "";
  }
  function openAuth(gate) {
    gateMode = !!gate;
    const acc = cfg().access;
    $("authClose").classList.toggle("hidden", gateMode);
    $("authModal").classList.toggle("auth-gate", gateMode);
    $("authEyebrow").textContent = gateMode ? "SIGN IN REQUIRED" : "YOUR ACCOUNT";
    $("authBlurb").textContent = gateMode ? `Please sign in to use ${cfg().branding.appName || "Orbit AI"}.` : "Sign in to keep your chats on every device.";
    $("authGoogle").classList.toggle("hidden", !acc.allowGoogle);
    $("authForm").classList.toggle("hidden", !acc.allowEmail);
    $("authOr").classList.toggle("hidden", !(acc.allowGoogle && acc.allowEmail));
    $("authSwitch").parentElement.classList.toggle("hidden", !acc.allowEmail);
    setAuthMode("in");
    $("authModal").classList.remove("hidden");
  }
  function closeAuth() { $("authModal").classList.add("hidden"); gateMode = false; }

  $("authClose").addEventListener("click", closeAuth);
  $("authSwitch").addEventListener("click", () => setAuthMode(authMode === "in" ? "up" : "in"));
  $("authGoogle").addEventListener("click", async () => {
    $("authError").textContent = "";
    try { await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider()); }
    catch (e) {
      if (e && e.code === "auth/popup-blocked") { try { await auth.signInWithRedirect(new firebase.auth.GoogleAuthProvider()); return; } catch (e2) { e = e2; } }
      $("authError").textContent = friendly(e);
    }
  });
  $("authForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    $("authError").textContent = "";
    const email = $("authEmail").value.trim(), pass = $("authPass").value;
    $("authSubmit").disabled = true;
    try {
      if (authMode === "in") await auth.signInWithEmailAndPassword(email, pass);
      else await auth.createUserWithEmailAndPassword(email, pass);
    } catch (e) { $("authError").textContent = friendly(e); }
    $("authSubmit").disabled = false;
  });
  $("authReset").addEventListener("click", async () => {
    const email = $("authEmail").value.trim();
    if (!email) { $("authError").textContent = "Type your email above first, then press this again."; return; }
    try { await auth.sendPasswordResetEmail(email); $("authError").style.color = "#7fe0b0"; $("authError").textContent = "Password reset email sent. Check your inbox."; setTimeout(() => { $("authError").style.color = ""; }, 6000); }
    catch (e) { $("authError").textContent = friendly(e); }
  });
  function signOut() {
    if (!confirm("Sign out? Your chats stay saved in your account, and this device's copy will be cleared.")) return;
    doSignOut();
  }
  async function doSignOut() {
    S.flush();
    await auth.signOut();
  }
  $("bannedOut").addEventListener("click", doSignOut);

  /* ============================== auth state ============================== */
  auth.onAuthStateChanged(async (u) => {
    const was = A.user;
    A.user = u;
    A.ready = true;
    if (u) {
      await bootUser(u);
    } else {
      stopSync();
      stopProfile();
      A.profile = null;
      if (was) wipeLocalChats(); // signed out: don't leave this account's chats on the device
    }
    refresh();
  });

  async function bootUser(u) {
    userRef = db.collection("users").doc(u.uid);
    try {
      const snap = await userRef.get();
      if (!snap.exists) {
        await userRef.set({ email: u.email || "", name: u.displayName || "", photo: u.photoURL || "", createdAt: FV.serverTimestamp(), lastSeen: FV.serverTimestamp(), lastDay: "", todayCount: 0, totalMessages: 0, banned: false });
      } else {
        await userRef.set({ email: u.email || "", name: u.displayName || snap.data().name || "", photo: u.photoURL || "", lastSeen: FV.serverTimestamp() }, { merge: true });
      }
    } catch (e) { console.warn("Could not save your profile:", e); }
    stopProfile();
    unsubProfile = userRef.onSnapshot((s) => { A.profile = s.exists ? s.data() : null; refresh(); }, (e) => console.warn(e));
    startSync(u);
  }

  /* ============================== limits, bans, counting ============================== */
  const limitFor = () => {
    const p = A.profile;
    if (p && typeof p.dailyLimit === "number") return p.dailyLimit; // per-user override (0 = unlimited)
    return Number(cfg().limits.dailyMessages) || 0;
  };
  const usedToday = () => (A.profile && A.profile.lastDay === localDay() ? Number(A.profile.todayCount) || 0 : 0);
  const guestUsed = () => { try { const g = JSON.parse(lsGet("orbit-guest-usage") || "{}"); return g.day === localDay() ? g.count || 0 : 0; } catch (e) { return 0; } };

  A.canRate = () => !!A.user && !!cfg().features.feedback;
  A.gate = function () {
    const c = cfg();
    if (c.access.requireLogin) {
      if (!A.ready) return "Signing you in… try again in a moment.";
      if (!A.user) { openAuth(true); return "Please sign in to chat."; }
    }
    if (A.user) {
      const p = A.profile;
      if (p && p.banned) return `Your account has been suspended.${p.banNote ? " " + p.banNote : ""}`;
      const lim = limitFor();
      if (lim > 0 && usedToday() >= lim) return `You've reached today's limit of ${lim} messages. It resets tomorrow.`;
    } else {
      const lim = Number(c.limits.guestDailyMessages) || 0;
      if (lim > 0 && guestUsed() >= lim) return `You've reached today's limit of ${lim} messages for guests. Sign in for more, or come back tomorrow.`;
    }
    return null;
  };
  A.count = function () {
    S.message();
    if (!A.user) { lsSet("orbit-guest-usage", JSON.stringify({ day: localDay(), count: guestUsed() + 1 })); refresh(); return; }
    if (!userRef) return;
    const n = usedToday() + 1;
    A.profile = Object.assign({}, A.profile || {}, { lastDay: localDay(), todayCount: n });
    userRef.set({ lastDay: localDay(), todayCount: n, totalMessages: FV.increment(1), lastSeen: FV.serverTimestamp() }, { merge: true }).catch((e) => console.warn(e));
    refresh();
  };
  A.onConfig = refresh;

  /* ============================== sidebar / gate UI ============================== */
  function refresh() {
    const c = cfg();
    const box = $("accountBox");
    const show = c.features.accounts || c.access.requireLogin;
    box.classList.toggle("hidden", !show);
    box.innerHTML = "";
    if (show) {
      if (A.user) {
        const who = document.createElement("div");
        who.className = "who";
        const av = document.createElement("div");
        av.className = "av";
        if (A.user.photoURL) { const im = new Image(); im.src = A.user.photoURL; im.alt = ""; im.referrerPolicy = "no-referrer"; av.appendChild(im); }
        else av.textContent = (A.user.displayName || A.user.email || "?").trim()[0].toUpperCase();
        const t = document.createElement("div");
        t.style.minWidth = "0";
        t.innerHTML = '<div class="nm"></div><div class="em"></div>';
        t.children[0].textContent = A.user.displayName || (A.user.email || "").split("@")[0] || "You";
        t.children[1].textContent = A.user.email || "";
        who.append(av, t);
        box.appendChild(who);
        const lim = limitFor();
        if (lim > 0) {
          const m = document.createElement("div");
          const used = usedToday();
          m.className = "meta" + (used >= lim ? " warn" : "");
          m.textContent = `${Math.min(used, lim)} / ${lim} messages today`;
          box.appendChild(m);
        }
        const out = document.createElement("button");
        out.type = "button"; out.textContent = "Sign out";
        out.addEventListener("click", signOut);
        box.appendChild(out);
      } else {
        const b = document.createElement("button");
        b.type = "button"; b.className = "signin-btn"; b.textContent = "Sign in to sync chats";
        b.addEventListener("click", () => openAuth(false));
        box.appendChild(b);
        const lim = Number(c.limits.guestDailyMessages) || 0;
        if (lim > 0) {
          const m = document.createElement("div");
          m.className = "meta";
          m.textContent = `${Math.min(guestUsed(), lim)} / ${lim} messages today`;
          box.appendChild(m);
        }
      }
    }
    $("storageNote").textContent = A.user ? "Chats sync to your account." : "Chats are saved in this browser.";

    // sign-in required: block the app until signed in
    if (c.access.requireLogin && A.ready && !A.user) { if ($("authModal").classList.contains("hidden") || !gateMode) openAuth(true); }
    else if (gateMode && A.user) closeAuth();
    else if (A.user && !$("authModal").classList.contains("hidden")) closeAuth();

    // suspended
    const banned = !!(A.user && A.profile && A.profile.banned);
    $("banned").classList.toggle("hidden", !banned);
    if (banned) $("bannedMsg").textContent = A.profile.banNote || "Please contact the administrator if you think this is a mistake.";
    // feedback buttons appear/disappear with sign-in; never redraw the chat while an answer is streaming
    const cr = A.canRate();
    if (cr !== lastCanRate && !state.busy) { lastCanRate = cr; renderChat(); }
  }
  let lastCanRate = false;

  /* ============================== cloud chats ============================== */
  const synced = {}; // chatId -> signature of what the cloud already has
  const sig = (c) => `${c.updatedAt}|${c.history.length}|${c.title}|${c.model}`;
  let saveTimer = null, firstSnap = true;

  function cloudShape(c) {
    let hist = c.history.map((m) => {
      const o = JSON.parse(JSON.stringify(m));
      if (o.image && o.image.src) delete o.image.src; // generated pictures are too big for the cloud copy
      if (o.attachments) o.attachments = o.attachments.map((a) => ({ id: a.id, name: a.name, kind: a.kind, size: a.size }));
      return o;
    });
    let truncated = false;
    while (hist.length > 2 && JSON.stringify(hist).length > 850000) { hist = hist.slice(2); truncated = true; }
    return { title: c.title, model: c.model || "", updatedAt: c.updatedAt, history: hist, truncated };
  }
  function chatsRef() { return userRef.collection("chats"); }

  C.queueSave = function () {
    if (!A.user || !userRef) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(pushDirty, 1500);
  };
  async function pushDirty() {
    if (!A.user || !userRef) return;
    for (const c of state.chats) {
      if (!c.history.length) continue;
      if (state.busy && c.id === state.activeId) continue; // wait until the answer is finished
      const s = sig(c);
      if (synced[c.id] === s) continue;
      try { await chatsRef().doc(c.id).set(cloudShape(c)); synced[c.id] = s; }
      catch (e) { console.warn("Could not sync chat:", e); }
    }
  }
  C.remove = function (id) {
    delete synced[id];
    if (A.user && userRef) chatsRef().doc(id).delete().catch((e) => console.warn(e));
  };

  function startSync(u) {
    stopSync();
    firstSnap = true;
    unsubChats = chatsRef().onSnapshot((snap) => {
      if (snap.metadata && snap.metadata.hasPendingWrites) return; // our own write
      let changed = false, activeChanged = false;
      snap.docChanges().forEach((ch) => {
        const id = ch.doc.id, d = ch.doc.data();
        if (ch.type === "removed") {
          const i = state.chats.findIndex((x) => x.id === id);
          if (i >= 0 && !(state.busy && id === state.activeId)) { state.chats.splice(i, 1); delete synced[id]; changed = true; if (id === state.activeId) activeChanged = true; }
          return;
        }
        const local = state.chats.find((x) => x.id === id);
        if (!local) {
          state.chats.push({ id, title: d.title, model: d.model, updatedAt: d.updatedAt, history: d.history || [] });
          synced[id] = sig(state.chats[state.chats.length - 1]); changed = true;
        } else if (d.updatedAt > local.updatedAt && !(state.busy && id === state.activeId)) {
          // keep pictures that only this device has
          (d.history || []).forEach((m, i) => {
            const lm = local.history[i];
            if (m.image && !m.image.src && lm && lm.image && lm.image.src) m.image.src = lm.image.src;
          });
          local.title = d.title; local.model = d.model; local.updatedAt = d.updatedAt; local.history = d.history || [];
          synced[id] = sig(local); changed = true; if (id === state.activeId) activeChanged = true;
        } else if (d.updatedAt === local.updatedAt) synced[id] = sig(local);
      });
      if (firstSnap) { firstSnap = false; adoptLocal(); }
      if (changed) {
        // a blank "New chat" that was only a placeholder can go once real chats arrive
        if (state.chats.length > 1) state.chats = state.chats.filter((c) => c.history.length || c.id === state.activeId);
        if (!activeChat()) {
          if (state.chats.length) state.activeId = [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt)[0].id; else createChat();
          activeChanged = true;
        }
        persistLocal(); renderSidebar();
        if (activeChanged && !state.busy) renderChat();
      }
    }, (e) => console.warn("Chat sync stopped:", e));
  }
  function adoptLocal() { C.queueSave(); } // chats made as a guest (or offline) are uploaded after the first sync
  function stopProfile() { if (unsubProfile) { unsubProfile(); unsubProfile = null; } }
  function stopSync() {
    if (unsubChats) { unsubChats(); unsubChats = null; }
    clearTimeout(saveTimer);
    Object.keys(synced).forEach((k) => delete synced[k]);
  }
  function wipeLocalChats() {
    state.chats = [];
    createChat();
    persistLocal(); renderSidebar(); renderChat();
  }
  window.addEventListener("pagehide", () => { if (A.user) { clearTimeout(saveTimer); pushDirty(); S.flush(); } });

  /* ============================== usage statistics ============================== */
  let pend = null;
  const blank = () => ({ day: utcDay(), msgs: 0, ok: 0, errors: 0, fallbacks: 0, up: 0, down: 0, byModel: {}, keySwitches: {}, active: 0 });
  const bm = (m) => (pend.byModel[m] = pend.byModel[m] || { n: 0, err: 0, ms: 0, up: 0, down: 0 });
  function touch() { if (!pend || pend.day !== utcDay()) { if (pend) flushNow(); pend = blank(); } }
  S.message = function () {
    if (!A.user) return;
    touch(); pend.msgs++;
    const k = `orbit-active-${A.user.uid}-${utcDay()}`;
    if (!lsGet(k)) { lsSet(k, "1"); pend.active++; }
    scheduleFlush();
  };
  S.attempt = function (model, ok, ms) {
    if (!A.user) return;
    touch();
    const m = bm(model);
    if (ok) { pend.ok++; m.n++; m.ms += Math.round(ms || 0); } else { pend.errors++; m.err++; }
    scheduleFlush();
  };
  S.fallback = function () { if (!A.user) return; touch(); pend.fallbacks++; scheduleFlush(); };
  S.keySwitch = function (provider) { if (!A.user) return; touch(); pend.keySwitches[provider] = (pend.keySwitches[provider] || 0) + 1; scheduleFlush(); };
  S.rate = function (model, rating, prev) {
    if (!A.user) return;
    touch();
    const m = bm(model);
    if (prev === 1) { m.up--; pend.up--; } else if (prev === -1) { m.down--; pend.down--; }
    if (rating === 1) { m.up++; pend.up++; } else if (rating === -1) { m.down++; pend.down++; }
    scheduleFlush();
  };
  let flushTimer = null;
  function scheduleFlush() { if (!flushTimer) flushTimer = setTimeout(flushNow, 20000); }
  function flushNow() {
    clearTimeout(flushTimer); flushTimer = null;
    if (!pend || !A.user) return;
    const p = pend; pend = null;
    const inc = (n) => FV.increment(n);
    const out = { day: p.day, msgs: inc(p.msgs), ok: inc(p.ok), errors: inc(p.errors), fallbacks: inc(p.fallbacks), up: inc(p.up), down: inc(p.down), activeUsers: inc(p.active), byModel: {}, keySwitches: {} };
    Object.entries(p.byModel).forEach(([k, v]) => { out.byModel[k] = { n: inc(v.n), err: inc(v.err), ms: inc(v.ms), up: inc(v.up), down: inc(v.down) }; });
    Object.entries(p.keySwitches).forEach(([k, v]) => { out.keySwitches[k] = inc(v); });
    db.collection("stats").doc(p.day).set(out, { merge: true }).catch((e) => console.warn("Could not save usage stats:", e));
  }
  S.flush = flushNow;
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushNow(); });

  /* ============================== feedback (👍 / 👎) ============================== */
  window.OrbitFeedback = {
    rate(chat, index, rating) {
      if (!A.user) return;
      const m = chat.history[index];
      if (!m) return;
      const prev = m.fb || 0;
      if (prev === rating) return; // already chosen
      m.fb = rating;
      const user = [...chat.history.slice(0, index)].reverse().find((x) => x.role === "user");
      const doc = {
        uid: A.user.uid, rating, model: m.model || "", sub: m.sub || "", chatId: chat.id, index,
        day: utcDay(), createdAt: FV.serverTimestamp(),
        prompt: String((user && (user.display || user.content)) || "").slice(0, 300),
        reply: m.image ? `[image] ${m.image.prompt || ""}`.slice(0, 500) : String(m.content || "").slice(0, 500)
      };
      db.collection("feedback").doc(`${A.user.uid}_${chat.id}_${index}`).set(doc).catch((e) => console.warn("Could not save feedback:", e));
      S.rate(m.model || "unknown", rating, prev);
    }
  };

  refresh();
})();
