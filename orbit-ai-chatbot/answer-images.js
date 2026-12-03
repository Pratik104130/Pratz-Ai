/* Pictures inside answers.
   The model is told (see note()) that it may put  [[image: search query]]  on its own line where a photo would help.
   This file removes those markers from the text, finds matching pictures and draws them as figures in place.

   Sources, in order (the admin picks in admin.html → AI behaviour):
     1. Google Images through the Custom Search API, only when the admin saved a key + search engine id
     2. Wikipedia lead pictures + Wikimedia Commons photos (free, no key)
     3. Openverse (free, no key), used to top up
   Results are cached in this browser for a week so repeated questions cost nothing (Google allows ~100 searches a day free). */
(function () {
  const TAG = /\[\[\s*image\s*:\s*([^\]\n]{2,140}?)\s*\]\]/gi;
  const PARTIAL = /\[\[[^\]]{0,160}$/; // a marker that is still being typed while the answer streams
  const CACHE_KEY = "orbit-imgcache-v1", TTL = 7 * 24 * 3600 * 1000, CAP = 80;
  const mem = new Map(), inflight = new Map();
  const enc = encodeURIComponent;
  const cfg = () => (window.state && state.remote && state.remote.answerImages) || { enabled: false, perFigure: 3, source: "auto", maxPerAnswer: 2 };

  /* ---------- text handling ---------- */
  function strip(text) {
    return String(text || "").replace(TAG, "").replace(PARTIAL, "").replace(/\n{3,}/g, "\n\n");
  }
  // Replace each marker with a token paragraph that renderMarkdown leaves alone; hydrate() swaps the token for a figure.
  function prepare(text, max) {
    const tags = [], seen = new Set();
    let t = String(text || "").replace(TAG, (m, q) => {
      q = q.trim();
      const k = q.toLowerCase();
      if (tags.length >= max || seen.has(k)) return "";
      seen.add(k);
      tags.push(q);
      return `\n\n@@IMG:${tags.length - 1}@@\n\n`;
    });
    t = t.replace(PARTIAL, "");
    return { text: t, tags };
  }
  function note(max) {
    return `\n\nPictures: when real photos would clearly help the reader (a place, landmark, person of public importance, animal, plant, food, object, product, artwork, historical event, or a scientific or anatomical subject), you may add up to ${max} marker${max > 1 ? "s" : ""}, each alone on its own line, written exactly as [[image: specific search query]]. Put one at the very start when it illustrates the whole answer, or right after the paragraph it belongs to. Make the query specific and searchable (for example "Taj Mahal at sunrise", not "building"). Do NOT add markers for code, maths, translations, emails or other writing tasks, opinions, casual chat, or abstract topics with no clear photo. Never mention the markers and never say you cannot show images.`;
  }

  /* ---------- drawing ---------- */
  function hydrate(md, tags, scope) {
    md.querySelectorAll("p, li").forEach((el) => {
      const txt = el.textContent.trim();
      const m = /^@@IMG:(\d+)@@$/.exec(txt);
      if (m) {
        const q = tags[Number(m[1])];
        if (q) el.replaceWith(figureFor(q, scope)); else el.remove();
      } else if (txt.includes("@@IMG:")) {
        el.innerHTML = el.innerHTML.replace(/@@IMG:\d+@@/g, "");
      }
    });
  }
  function figureFor(q, scope) {
    if (scope && scope.has(q)) return scope.get(q); // while an answer streams the same element is reused, so nothing flickers
    const fig = document.createElement("figure");
    fig.className = "ans-fig loading";
    fig.dataset.q = q;
    fig.innerHTML = '<div class="ans-skel" aria-hidden="true"></div>';
    if (scope) scope.set(q, fig);
    search(q).then((items) => fill(fig, q, items)).catch(() => fig.remove());
    return fig;
  }
  const niceTitle = (t) => String(t || "").replace(/^File:/i, "").replace(/\.(jpe?g|png|webp|gif|tiff?)$/i, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
  function relayout(fig) {
    const n = fig.querySelectorAll(".ans-img").length;
    if (!n) { fig.remove(); return; }
    fig.className = "ans-fig n" + Math.min(n, 4);
  }
  function fill(fig, q, items) {
    if (!items || !items.length) { fig.remove(); return; }
    fig.className = "ans-fig n" + Math.min(items.length, 4);
    fig.innerHTML = "";
    const grid = document.createElement("div");
    grid.className = "ans-grid";
    items.forEach((it) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ans-img";
      b.title = [niceTitle(it.title), it.credit].filter(Boolean).join(" — ");
      b.setAttribute("aria-label", "View picture: " + (niceTitle(it.title) || q));
      const img = new Image();
      img.alt = niceTitle(it.title) || q;
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      let retried = false;
      img.addEventListener("error", () => {
        if (!retried && it.alt && it.alt !== img.src) { retried = true; img.src = it.alt; return; } // some sites block hot-linking: use the small copy
        b.remove(); relayout(fig);
      });
      img.src = it.src;
      b.appendChild(img);
      b.addEventListener("click", () => openLightbox({ src: img.currentSrc || img.src, alt: [niceTitle(it.title) || q, it.source].filter(Boolean).join(" · ") }));
      grid.appendChild(b);
    });
    fig.appendChild(grid);
    const first = items[0];
    const cap = document.createElement("figcaption");
    const t = document.createElement("span");
    t.className = "cap-title";
    t.textContent = niceTitle(first.title) || q;
    cap.appendChild(t);
    const sources = [...new Set(items.map((i) => i.source).filter(Boolean))].join(", ");
    if (sources) {
      const a = document.createElement(first.link ? "a" : "span");
      a.className = "cap-src";
      a.textContent = sources;
      if (first.link) { a.href = first.link; a.target = "_blank"; a.rel = "noopener noreferrer"; a.title = "Open the source page"; }
      cap.appendChild(a);
    }
    fig.appendChild(cap);
  }

  /* ---------- searching ---------- */
  function readCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"); } catch (e) { return {}; } }
  function writeCache(key, items) {
    try {
      const c = readCache();
      c[key] = { t: Date.now(), items };
      const keys = Object.keys(c).sort((a, b) => c[b].t - c[a].t);
      keys.slice(CAP).forEach((k) => delete c[k]);
      localStorage.setItem(CACHE_KEY, JSON.stringify(c));
    } catch (e) { /* storage full or blocked: the memory cache still works */ }
  }
  function search(q) {
    const key = q.toLowerCase().trim() + "|" + (cfg().source || "auto") + "|" + (cfg().perFigure || 3);
    if (mem.has(key)) return Promise.resolve(mem.get(key));
    const hit = readCache()[key];
    if (hit && Date.now() - hit.t < TTL && hit.items && hit.items.length) { mem.set(key, hit.items); return Promise.resolve(hit.items); }
    if (inflight.has(key)) return inflight.get(key);
    const p = doSearch(q).then((items) => {
      if (items.length) { mem.set(key, items); writeCache(key, items); }
      return items;
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }
  async function fetchJson(url, ms) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms || 7000);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (!r.ok) { const e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
      return await r.json();
    } finally { clearTimeout(timer); }
  }
  async function doSearch(q) {
    const c = cfg();
    const per = Math.max(1, Math.min(4, Number(c.perFigure) || 3));
    let out = [];
    if (c.source !== "free" && c.googleCx && window.KeyPool && KeyPool.list("googleimg").length) {
      try { out = await google(q, per, c); } catch (e) { /* fall back to the free sources */ }
    }
    if (!out.length && c.source !== "google") {
      const [wp, cm] = await Promise.all([wikipedia(q, per).catch(() => []), commons(q, per).catch(() => [])]);
      out = dedupe([wp[0], ...cm, ...wp.slice(1)].filter(Boolean));
      if (out.length < per) out = dedupe(out.concat(await openverse(q, per).catch(() => [])));
    }
    return out.slice(0, per);
  }
  const dedupe = (list) => { const s = new Set(); return list.filter((x) => (s.has(x.src) ? false : s.add(x.src))); };

  async function google(q, per, c) {
    const key = KeyPool.pick("googleimg");
    const url = `https://www.googleapis.com/customsearch/v1?key=${enc(key)}&cx=${enc(c.googleCx)}&q=${enc(q)}&searchType=image&num=${Math.min(10, per + 3)}&imgSize=large${c.safeSearch === false ? "" : "&safe=active"}`;
    let d;
    try { d = await fetchJson(url, 8000); }
    catch (e) { if (e.status === 429) KeyPool.bad(key, 3600 * 1000); else if (e.status === 403 || e.status === 400) KeyPool.bad(key, 10 * 60 * 1000); throw e; }
    return (d.items || []).filter((it) => it.link || (it.image && it.image.thumbnailLink)).map((it) => {
      const thumb = it.image && it.image.thumbnailLink;
      const https = /^https:/i.test(it.link || "");
      return { src: https ? it.link : thumb, alt: https ? thumb : "", full: it.link || thumb, title: it.title, link: (it.image && it.image.contextLink) || it.link, source: it.displayLink || "Google Images", credit: it.displayLink || "" };
    }).filter((it) => it.src).slice(0, per);
  }
  async function wikipedia(q, per) {
    const d = await fetchJson(`https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrsearch=${enc(q)}&gsrlimit=${per + 2}&prop=pageimages|info&piprop=thumbnail&pithumbsize=1000&inprop=url`);
    return Object.values((d.query && d.query.pages) || {})
      .sort((a, b) => (a.index || 0) - (b.index || 0))
      .filter((p) => p.thumbnail && p.thumbnail.source && p.thumbnail.width >= 400)
      .map((p) => ({ src: p.thumbnail.source, full: p.thumbnail.source, title: p.title, link: p.fullurl, source: "Wikipedia", credit: "Wikipedia" }));
  }
  async function commons(q, per) {
    const d = await fetchJson(`https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrsearch=${enc(q)}&gsrlimit=${per * 3}&prop=imageinfo&iiprop=url|mime|size|extmetadata&iiurlwidth=1000`);
    return Object.values((d.query && d.query.pages) || {})
      .sort((a, b) => (a.index || 0) - (b.index || 0))
      .map((p) => ({ p, ii: p.imageinfo && p.imageinfo[0] }))
      .filter(({ ii }) => ii && /^image\/(jpeg|png|webp)$/.test(ii.mime) && ii.width >= 600 && ii.height >= 300 && (ii.thumburl || ii.url))
      .map(({ p, ii }) => {
        const lic = ii.extmetadata && ii.extmetadata.LicenseShortName && ii.extmetadata.LicenseShortName.value;
        return { src: ii.thumburl || ii.url, full: ii.thumburl || ii.url, title: p.title, link: ii.descriptionurl, source: "Wikimedia Commons", credit: "Wikimedia Commons" + (lic ? " · " + lic : "") };
      });
  }
  async function openverse(q, per) {
    const d = await fetchJson(`https://api.openverse.org/v1/images/?q=${enc(q)}&page_size=${per * 2}&mature=false`);
    return (d.results || []).filter((r) => r.thumbnail || r.url).map((r) => ({
      src: r.thumbnail || r.url, alt: r.url, full: r.url, title: r.title, link: r.foreign_landing_url,
      source: "Openverse", credit: ["Openverse", r.creator, r.license ? r.license.toUpperCase() : ""].filter(Boolean).join(" · ")
    }));
  }

  window.OrbitImages = { prepare, hydrate, strip, note, search };
})();
