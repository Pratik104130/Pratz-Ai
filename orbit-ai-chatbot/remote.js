/* Loads the admin-controlled settings and API keys from Firebase (Firestore) and keeps them live.
   config/app  -> app settings (models, features, branding, maintenance ...)
   config/keys -> API keys
   Whenever the admin saves something in admin.html, every open copy of the app updates within seconds. */
(function () {
  const DEFAULTS = window.ORBIT_DEFAULTS;
  const KEY_FIELDS = window.ORBIT_KEY_FIELDS;

  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  function merge(base, over) {
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    if (!isObj(over)) return out;
    Object.keys(over).forEach((k) => {
      if (isObj(base[k]) && isObj(over[k])) out[k] = merge(base[k], over[k]);
      else if (over[k] !== undefined && over[k] !== null && (!(k in base) || typeof base[k] === typeof over[k])) out[k] = over[k];
    });
    return out;
  }

  const R = (window.OrbitRemote = {
    status: "loading", // loading | ready | error
    error: "",
    config: merge(DEFAULTS, {}),
    keys: {},     // first key per provider ("" = none), kept for simple "is there a key" checks
    keyLists: {}, // every key per provider, used for rotation
    onChange(fn) { listeners.push(fn); if (R.status !== "loading") fn(R); },
    start
  });
  const listeners = [];
  const notify = () => listeners.forEach((fn) => { try { fn(R); } catch (e) { console.error(e); } });
  const got = { app: false, keys: false };
  function maybeReady() { if (got.app && got.keys) { R.status = "ready"; R.error = ""; notify(); } }
  function fail(msg) { R.status = "error"; R.error = msg; notify(); }

  function start() {
    if (!window.firebase || !window.firebase.firestore) { fail("Could not load Firebase. Check your internet connection."); return; }
    try {
      if (!firebase.apps.length) firebase.initializeApp(window.ORBIT_FIREBASE);
      const db = firebase.firestore();
      db.collection("config").doc("app").onSnapshot((snap) => {
        R.config = merge(DEFAULTS, snap.exists ? snap.data() : {});
        got.app = true;
        if (R.status === "ready") notify(); else maybeReady();
      }, (err) => fail(explain(err)));
      db.collection("config").doc("keys").onSnapshot((snap) => {
        const d = snap.exists ? snap.data() : {};
        const keys = {}, lists = {};
        KEY_FIELDS.forEach((k) => { lists[k] = toKeyList(d[k]); keys[k] = lists[k][0] || ""; });
        R.keys = keys;
        R.keyLists = lists;
        got.keys = true;
        if (R.status === "ready") notify(); else maybeReady();
      }, (err) => fail(explain(err)));
    } catch (e) { fail(String(e && e.message || e)); }
  }
  function explain(err) {
    if (err && err.code === "permission-denied") return "The app can't read its settings. The administrator needs to publish the Firestore rules.";
    return "Could not load settings: " + (err && err.message ? err.message : err);
  }
  window.OrbitMerge = merge;
  // A provider's keys may be saved as an array, or as one string with keys separated by new lines, commas or spaces.
  function toKeyList(v) {
    const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,;]+/) : [];
    return [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))];
  }
  window.OrbitKeyList = toKeyList;
})();
