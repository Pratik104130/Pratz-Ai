// Small, safe markdown renderer (no dependencies). All text is HTML-escaped first.
(function (root) {
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function inline(text) {
    let t = esc(text);
    const codes = [];
    t = t.replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return "\u0001" + (codes.length - 1) + "\u0001"; });
    t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    t = t.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
    t = t.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    t = t.replace(/==([^=]+)==/g, "<mark>$1</mark>");
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    t = t.replace(/\u0002(\d+)\u0002/g, (m, i) => (curMaths[i] ? mathHtml(curMaths[i]) : ""));
    t = t.replace(/\u0001(\d+)\u0001/g, (m, i) => "<code>" + codes[i] + "</code>");
    return t;
  }


  /* ---------- maths: a small LaTeX-to-HTML converter (no dependencies, works offline) ---------- */
  const SYM = { Omega: "Ω", omega: "ω", alpha: "α", beta: "β", gamma: "γ", Gamma: "Γ", delta: "δ", Delta: "Δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", Theta: "Θ", iota: "ι", kappa: "κ", lambda: "λ", Lambda: "Λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", Pi: "Π", rho: "ρ", sigma: "σ", Sigma: "Σ", tau: "τ", phi: "φ", varphi: "φ", Phi: "Φ", chi: "χ", psi: "ψ", Psi: "Ψ",
    cdot: "·", times: "×", div: "÷", pm: "±", mp: "∓", leq: "≤", le: "≤", geq: "≥", ge: "≥", neq: "≠", ne: "≠", approx: "≈", equiv: "≡", sim: "∼", propto: "∝", infty: "∞", to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔", Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔", implies: "⇒", iff: "⇔", sum: "∑", prod: "∏", int: "∫", oint: "∮", partial: "∂", nabla: "∇", degree: "°", circ: "∘", ldots: "…", cdots: "⋯", dots: "…", in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆", cup: "∪", cap: "∩", forall: "∀", exists: "∃", neg: "¬", land: "∧", lor: "∨", angle: "∠", perp: "⊥", parallel: "∥", therefore: "∴", because: "∵", hbar: "ħ", ell: "ℓ", prime: "′", star: "⋆", bullet: "•", mid: "∣", langle: "⟨", rangle: "⟩",
    sin: "sin", cos: "cos", tan: "tan", cot: "cot", sec: "sec", csc: "csc", log: "log", ln: "ln", exp: "exp", lim: "lim", max: "max", min: "min", det: "det", sinh: "sinh", cosh: "cosh", tanh: "tanh", arcsin: "arcsin", arccos: "arccos", arctan: "arctan" };
  const FUNCS = new Set("sin cos tan cot sec csc log ln exp lim max min det sinh cosh tanh arcsin arccos arctan".split(" "));
  const SPACE = { ",": "mthin", ";": "mmed", ":": "mmed", "!": "", " ": "mmed", quad: "mquad", qquad: "mqquad" };

  function tex(src) {
    let p = 0;
    const n = src.length;
    const skipWs = () => { while (p < n && /\s/.test(src[p])) p++; };
    function raw() { // contents of {...} as plain text
      skipWs();
      if (src[p] !== "{") return src[p] ? src[p++] : "";
      let d = 0, start = ++p;
      while (p < n) { if (src[p] === "{") d++; else if (src[p] === "}") { if (!d) break; d--; } p++; }
      const t = src.slice(start, p); p++;
      return t;
    }
    function arg() {
      skipWs();
      if (src[p] === "{") { p++; const g = group(); p++; return g; }
      if (p >= n) return "";
      return bare();
    }
    function group() {
      let out = "";
      while (p < n && src[p] !== "}") out += scripted();
      return out;
    }
    function scripted() {
      let base = atom();
      for (;;) {
        skipWs();
        const c = src[p];
        if (c !== "^" && c !== "_") break;
        p++;
        const a = arg();
        base += c === "^" ? "<sup>" + a + "</sup>" : "<sub>" + a + "</sub>";
      }
      return base;
    }
    function bare() { // one token with no scripts
      const save = src[p];
      if (save === "\\") return atom();
      p++;
      return /[A-Za-z]/.test(save) ? "<i>" + esc(save) + "</i>" : esc(save);
    }
    function atom() {
      const c = src[p];
      if (c === undefined) return "";
      if (/\s/.test(c)) { p++; return ""; }
      if (c === "{") { p++; const g = group(); p++; return g; }
      if (c === "}") { p++; return ""; }
      if (c === "&") { p++; return '<span class="mquad"></span>'; }
      if (c === "^" || c === "_") return "";
      if (/[A-Za-z]/.test(c)) { let r = ""; while (p < n && /[A-Za-z]/.test(src[p])) r += src[p++]; return "<i>" + esc(r) + "</i>"; }
      if (/[0-9]/.test(c)) { let r = ""; while (p < n && /[0-9.]/.test(src[p])) r += src[p++]; return esc(r); }
      if (c === "+" || c === "-" || c === "=" || c === "<" || c === ">" || c === "*" || c === "/") {
        p++;
        const ch = c === "-" ? "−" : c === "*" ? "∗" : c;
        return '<span class="mo">' + esc(ch) + "</span>";
      }
      if (c === "'") { p++; return "′"; }
      if (c !== "\\") { p++; return esc(c); }
      p++;
      let name = "";
      if (/[A-Za-z]/.test(src[p] || "")) { while (p < n && /[A-Za-z]/.test(src[p])) name += src[p++]; }
      else { name = src[p++] || ""; }
      switch (name) {
        case "frac": case "dfrac": case "tfrac": { const a = arg(), b = arg(); return '<span class="mfrac"><span class="mnum">' + a + '</span><span class="mden">' + b + "</span></span>"; }
        case "sqrt": {
          let idx = "";
          skipWs();
          if (src[p] === "[") { const e = src.indexOf("]", p); if (e > 0) { idx = src.slice(p + 1, e); p = e + 1; } }
          const a = arg();
          return (idx ? "<sup class=\"mroot\">" + esc(idx) + "</sup>" : "") + '<span class="msqrt">√</span><span class="msqrtb">' + a + "</span>";
        }
        case "text": case "textrm": case "mathrm": case "mbox": case "operatorname": case "textit": case "mathsf": return '<span class="mt">' + esc(raw()) + "</span>";
        case "mathbf": case "textbf": case "boldsymbol": case "bm": return "<b>" + arg() + "</b>";
        case "mathit": case "mathcal": case "mathbb": case "mathscr": return arg();
        case "left": case "right": { skipWs(); let d = src[p++] || ""; if (d === "\\") d = src[p++] || ""; return d === "." ? "" : esc(d === "{" || d === "}" ? d : d); }
        case "overline": case "bar": return '<span class="mover">' + arg() + "</span>";
        case "vec": return arg() + "⃗";
        case "hat": return arg() + "̂";
        case "dot": return arg() + "̇";
        case "tilde": return arg() + "̃";
        case "underline": return "<u>" + arg() + "</u>";
        case "begin": case "end": raw(); return "";
        case "\\": return "<br>";
        case "{": case "}": case "%": case "$": case "&": case "_": case "#": return esc(name);
        case "|": return "‖";
        case "displaystyle": case "textstyle": case "limits": case "nolimits": case "big": case "Big": case "bigg": case "Bigg": return "";
        default:
          if (name in SPACE) return SPACE[name] ? '<span class="' + SPACE[name] + '"></span>' : "";
          if (FUNCS.has(name)) return '<span class="mt">' + esc(SYM[name]) + "</span>";
          if (name in SYM) return '<span class="msym">' + esc(SYM[name]) + "</span>";
          return esc(name);
      }
    }
    let out = "";
    while (p < n) { const before = p; out += scripted(); if (p === before) p++; }
    return out;
  }
  let curMaths = [];
  const mathHtml = (m) => {
    let h;
    try { h = tex(m.tex.trim()); } catch (e) { h = esc(m.tex); }
    return m.disp ? '<div class="math-block">' + h + "</div>" : '<span class="math">' + h + "</span>";
  };

  const isTableSep = (l) => l.includes("-") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  function splitRow(l) {
    l = l.trim();
    if (l.startsWith("|")) l = l.slice(1);
    if (l.endsWith("|")) l = l.slice(0, -1);
    return l.split("|").map((c) => c.trim());
  }


  /* ---------- syntax highlighting for code blocks ---------- */
  const W = (str) => new Set(str.split(" "));
  const KW = {
    py: W("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case"),
    js: W("async await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch throw try typeof var void while with yield interface type enum implements namespace declare readonly public private protected abstract as"),
    c: W("abstract auto break case catch char class const continue default delete do double else enum explicit export extern final finally float for fn func go goto if impl implements import in inline instanceof int interface let long loop match mod mut namespace new override package private protected pub public return short signed sizeof static struct super switch template this throw throws trait try typedef typename union unsigned use using var virtual void volatile while where yield def val fun when object data string bool byte readonly select defer chan range map foreach echo function"),
    sql: W("select from where and or not insert into values update set delete create table alter drop index join left right inner outer full on group by order having limit offset as distinct union all null is in like between case when then else end primary key foreign references default unique count sum avg min max asc desc"),
    sh: W("if then elif else fi for while until do done case esac in function select time return exit break continue export local readonly unset echo cd ls cat grep sed awk sudo apt git npm pip python node curl wget mkdir rm cp mv chmod chown source alias"),
  };
  const LIT = W("true false null undefined None True False nil NULL NaN Infinity this self super void");
  const ALIAS = { js: "js", javascript: "js", jsx: "js", ts: "js", typescript: "js", tsx: "js", node: "js", mjs: "js",
    py: "py", python: "py", python3: "py", sh: "sh", bash: "sh", shell: "sh", zsh: "sh", console: "sh", terminal: "sh",
    java: "c", c: "c", cpp: "c", "c++": "c", cs: "c", csharp: "c", go: "c", golang: "c", rust: "c", rs: "c", kotlin: "c", swift: "c", php: "c", dart: "c", scala: "c",
    sql: "sql", mysql: "sql", postgres: "sql", postgresql: "sql", json: "json", jsonc: "json",
    html: "html", xml: "html", svg: "html", vue: "html", css: "css", scss: "css", less: "css",
    yaml: "yaml", yml: "yaml", toml: "yaml", ini: "yaml" };

  const span = (cls, t) => '<span class="tok-' + cls + '">' + esc(t) + "</span>";

  function hlGeneric(code, fam) {
    const comment = fam === "py" || fam === "sh" ? "#[^\\n]*" : fam === "sql" ? "--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/" : "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/";
    const str = (fam === "py" ? '"""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\'|' : "") +
      (fam === "js" ? "`(?:\\\\[\\s\\S]|[^`\\\\])*`|" : "") +
      '(?:[rbfRBF]{1,2})?"(?:\\\\.|[^"\\\\\\n])*"|(?:[rbfRBF]{1,2})?\'(?:\\\\.|[^\'\\\\\\n])*\'';
    const re = new RegExp("(" + comment + ")|(" + str + ")|(\\$\\{?[A-Za-z_]\\w*\\}?)|(\\b0x[0-9a-fA-F]+\\b|\\b\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b)|(@[A-Za-z_][\\w.]*)|([A-Za-z_$][\\w$]*)", "g");
    const kws = KW[fam];
    let out = "", last = 0, m, prevKw = "";
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      last = re.lastIndex;
      const t = m[0];
      if (m[1]) out += span("com", t);
      else if (m[2]) out += span("str", t);
      else if (m[3]) out += fam === "sh" ? span("var", t) : esc(t);
      else if (m[4]) out += span("num", t);
      else if (m[5]) out += span("fn", t);
      else {
        const lower = fam === "sql" ? t.toLowerCase() : t;
        const next = code.slice(re.lastIndex).match(/^\s*(.)/);
        if (kws.has(lower)) { out += span("kw", t); prevKw = lower; last = re.lastIndex; continue; }
        if (LIT.has(t)) out += span("lit", t);
        else if (/^(def|function|fn|func|fun)$/.test(prevKw) ) out += span("fn", t);
        else if (/^(class|interface|struct|enum|trait|type|namespace)$/.test(prevKw)) out += span("type", t);
        else if (next && next[1] === "(" && fam !== "sql") out += span("fn", t);
        else if (/^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$/.test(t)) out += span("type", t);
        else out += esc(t);
        prevKw = "";
        continue;
      }
      prevKw = "";
    }
    return out + esc(code.slice(last));
  }

  function hlJson(code) {
    const re = /("(?:\\.|[^"\\\n])*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b/g;
    let out = "", last = 0, m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index)); last = re.lastIndex;
      if (m[1]) out += m[2] ? span("prop", m[1]) + esc(m[2]) : span("str", m[1]);
      else if (m[3]) out += span("num", m[3]);
      else out += span("lit", m[4]);
    }
    return out + esc(code.slice(last));
  }

  function hlHtml(code) {
    const re = /(<!--[\s\S]*?-->)|(<\/?)([A-Za-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?>)/g;
    let out = "", last = 0, m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index)); last = re.lastIndex;
      if (m[1]) { out += span("com", m[1]); continue; }
      out += esc(m[2]) + span("tag", m[3]);
      out += m[4].replace(/("[^"]*"|'[^']*')|([\w:@.-]+)(?==)|([^"'\w]+|\w+)/g,
        (x, q, a, o) => q ? span("str", q) : a ? span("attr", a) : esc(o));
      out += esc(m[5]);
    }
    return out + esc(code.slice(last));
  }

  function hlCss(code) {
    const re = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(#[0-9a-fA-F]{3,8}\b|-?\b\d*\.?\d+(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?\b)|(@[\w-]+)|([A-Za-z-]+)(?=\s*:(?!:))|([.#][A-Za-z_][\w-]*)/g;
    let out = "", last = 0, m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index)); last = re.lastIndex;
      out += m[1] ? span("com", m[0]) : m[2] ? span("str", m[0]) : m[3] ? span("num", m[0]) :
        m[4] ? span("kw", m[0]) : m[5] ? span("prop", m[0]) : span("type", m[0]);
    }
    return out + esc(code.slice(last));
  }

  function hlYaml(code) {
    return code.split("\n").map((line) => {
      const c = line.match(/^(.*?)(\s+#.*|^#.*)$/);
      let body = c ? c[1] : line, com = c ? c[2] : "";
      const k = body.match(/^(\s*(?:-\s+)?)([A-Za-z0-9_.\-"']+)(\s*[:=])(.*)$/);
      let html;
      if (k) {
        const v = k[4].replace(/^(\s*)("[^"]*"|'[^']*')/, (x, sp, q) => esc(sp) + span("str", q));
        html = esc(k[1]) + span("prop", k[2]) + esc(k[3]) + (/span class/.test(v) ? v : esc(k[4]).replace(/\b(true|false|null)\b/g, '<span class="tok-lit">$1</span>').replace(/(^|\s)(-?\d+(?:\.\d+)?)(?=\s|$)/g, '$1<span class="tok-num">$2</span>'));
      } else html = esc(body);
      return html + (com ? span("com", com) : "");
    }).join("\n");
  }

  function highlightCode(code, lang) {
    const fam = ALIAS[String(lang || "").toLowerCase()];
    if (!fam || code.length > 20000) return esc(code);
    try {
      if (fam === "json") return hlJson(code);
      if (fam === "html") return hlHtml(code);
      if (fam === "css") return hlCss(code);
      if (fam === "yaml") return hlYaml(code);
      return hlGeneric(code, fam);
    } catch (e) { return esc(code); }
  }

  function codeHtml(b) {
    return '<div class="code-block"><div class="code-head"><span>' + esc(b.lang || "code") +
      '</span><button type="button" class="copy-code" data-action="copy-code">Copy</button></div>' +
      "<pre><code>" + highlightCode(b.code, b.lang) + "</code></pre></div>";
  }

  function renderMarkdown(src) {
    const blocks = [];
    src = String(src);
    if ((src.match(/```/g) || []).length % 2) src += "\n```"; // close a code block that was cut off
    src = src.replace(/```([\w+-]*)[^\S\n]*\n?([\s\S]*?)```/g, (m, lang, code) => {
      blocks.push({ lang, code: code.replace(/\n$/, "") });
      return "\n\u0000CODE" + (blocks.length - 1) + "\u0000\n";
    });
    curMaths = [];
    const keep = (t, disp) => { curMaths.push({ tex: t, disp }); return "\u0002" + (curMaths.length - 1) + "\u0002"; };
    src = src.replace(/\\\[([\s\S]+?)\\\]/g, (m, t) => "\n" + keep(t, true) + "\n")
      .replace(/\$\$([\s\S]+?)\$\$/g, (m, t) => "\n" + keep(t, true) + "\n")
      .replace(/\\\(([\s\S]+?)\\\)/g, (m, t) => keep(t, false))
      .replace(/\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (m, t) => (/[\\^_=]/.test(t) ? keep(t, false) : m));
    const lines = src.split("\n");
    const out = [];
    const listRe = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
    const codeRe = /^\u0000CODE(\d+)\u0000$/;
    const mathLine = /^\s*\u0002(\d+)\u0002\s*$/;
    const isStart = (idx) => {
      const l = lines[idx];
      return codeRe.test(l) || mathLine.test(l) || /^#{1,4}\s+/.test(l) || /^\s*(-{3,}|\*{3,})\s*$/.test(l) ||
        /^\s*>/.test(l) || listRe.test(l) ||
        (l.includes("|") && idx + 1 < lines.length && isTableSep(lines[idx + 1]));
    };
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m;
      if (!line.trim()) { i++; continue; }
      if ((m = line.match(codeRe))) { out.push(codeHtml(blocks[+m[1]])); i++; continue; }
      if ((m = line.match(mathLine)) && curMaths[+m[1]]) { out.push(mathHtml({ tex: curMaths[+m[1]].tex, disp: true })); i++; continue; }
      if ((m = line.match(/^(#{1,4})\s+(.*)$/))) {
        const n = m[1].length + 1;
        out.push("<h" + n + ">" + inline(m[2]) + "</h" + n + ">"); i++; continue;
      }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
      if (/^\s*>/.test(line)) {
        const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
        out.push("<blockquote>" + q.map(inline).join("<br>") + "</blockquote>"); continue;
      }
      if (listRe.test(line)) {
        const ordered = /^\s*\d/.test(line);
        const items = [];
        while (i < lines.length && listRe.test(lines[i])) { items.push(lines[i].match(listRe)[2]); i++; }
        const tag = ordered ? "ol" : "ul";
        out.push("<" + tag + ">" + items.map((x) => "<li>" + inline(x) + "</li>").join("") + "</" + tag + ">"); continue;
      }
      if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) { rows.push(splitRow(lines[i])); i++; }
        out.push("<table><thead><tr>" + head.map((c) => "<th>" + inline(c) + "</th>").join("") + "</tr></thead><tbody>" +
          rows.map((r) => "<tr>" + r.map((c) => "<td>" + inline(c) + "</td>").join("") + "</tr>").join("") +
          "</tbody></table>");
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && (para.length === 0 || !isStart(i))) { para.push(lines[i]); i++; }
      out.push("<p>" + para.map(inline).join("<br>") + "</p>");
    }
    return out.join("");
  }

  root.renderMarkdown = renderMarkdown;
  root.highlightCode = highlightCode;
  if (typeof module !== "undefined") module.exports = { renderMarkdown, highlightCode };
})(typeof window !== "undefined" ? window : globalThis);
