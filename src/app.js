// Adapted from Relic v0.1.0 tools/workbench/index.html under Apache-2.0.
import {declarations, evaluate} from "./engine.js";
import {scanRules, traceProgram} from "./trace.js";

let files, fileName, chosenSite;
const storage = (() => {
  try { return window.localStorage; }
  catch { return {getItem: () => null, setItem: () => {}}; }
})();

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const NODE_COLORS = {
  function: "#c678dd", call: "#e5a15c", variable: "#61afef",
  member: "#56b6c2", expr: "#8a93a3",
};
const NODE_R = { function: 10, call: 8, variable: 8, member: 8, expr: 5.5 };

// how each relation becomes edges: [fromCol, toCol, color, defaultOn, dashed]
const EDGE_SPECS = {
  calls:          { from: 0, to: 2, color: "#e0a458", on: true },
  contains:       { color: "#49506226", colorLine: "#495062", on: true },  // synthetic: caller -> call
  call_args:      { from: 0, to: 2, color: "#7b8496", on: false },
  decl_refs_var:  { from: 0, to: 1, color: "#5b9bd5", on: true },
  decl_refs_func: { from: 0, to: 1, color: "#b07fd8", on: true },
  var_inits:      { from: 0, to: 1, color: "#6fc28b", on: true },
  assigns:        { from: 0, to: 1, color: "#e06c75", on: true },
  returns:        { from: 0, to: 1, color: "#98c379", on: true },
  expr_child:       { from: 0, to: 1, color: "#454c5c", on: false },
  member_refs:    { from: 0, to: 1, color: "#56b6c2", on: true },
  func_params:    { from: 2, to: 0, color: "#7f9fd8", on: false },
};

const S = {
  session: null, facts: {}, meta: null,
  nodes: [], nodeById: new Map(), edges: [],
  loc: new Map(), text: new Map(),
  relOn: {}, highlight: new Set(), selected: null,
};
for (const [rel, spec] of Object.entries(EDGE_SPECS)) S.relOn[rel] = spec.on;

function setStatus(msg, cls) {
  const el = $("#status");
  el.textContent = msg; el.className = cls || ""; el.title = msg;
}

// ---------- graph model ----------

function factRows(rel) { return S.facts[rel] || []; }

function buildGraph() {
  const info = new Map();   // id -> {label, kind}
  const put = (id, kind, label) => {
    if (id === "0") return;
    const cur = info.get(id);
    if (!cur) info.set(id, { kind, label });
    else {
      if (!cur.label && label) cur.label = label;
      const rank = { function: 0, call: 1, variable: 2, member: 3, expr: 4 };
      if (label && rank[kind] < rank[cur.kind]) { cur.kind = kind; cur.label = label; }
    }
  };

  // several rows can share one id (a call and its callee expression share
  // their begin location); keep the longest text and the widest span
  S.text = new Map();
  for (const r of factRows("expr_text")) {
    const cur = S.text.get(r[0]);
    if (cur === undefined || r[1].length > cur.length) S.text.set(r[0], r[1]);
  }
  const spanSize = l => (l.el - l.bl) * 10000 + (l.ec - l.bc);
  S.loc = new Map();
  for (const r of factRows("locations")) {
    const span = { file: files.get(r[1]), bl: +r[2], bc: +r[3], el: +r[4], ec: +r[5] };
    const cur = S.loc.get(r[0]);
    if (!cur || spanSize(span) > spanSize(cur)) S.loc.set(r[0], span);
  }
  S.indirect = new Set(factRows("indirect_calls").map(r => r[0]));

  for (const r of factRows("functions")) put(r[0], "function", r[1]);
  for (const r of factRows("calls")) put(r[0], "call", S.text.get(r[0]) || "call");
  for (const r of factRows("variables")) put(r[0], "variable", r[1]);
  for (const r of factRows("member_refs")) {
    const t = S.text.get(r[0]) || "";
    const name = t.split(/->|\./).pop().replace(/\(.*/, "").trim();
    put(r[1], "member", "." + (name || ("#" + r[1])));
  }

  // edges from enabled relations; nodes referenced by them get expr fallback
  const edges = [];
  const need = new Set();
  const addEdge = (rel, a, b, label) => {
    if (a === "0" || b === "0" || a === b) return;
    edges.push({ rel, a, b, label });
    need.add(a); need.add(b);
  };
  for (const [rel, spec] of Object.entries(EDGE_SPECS)) {
    if (!S.relOn[rel]) continue;
    if (rel === "contains") {
      for (const r of factRows("calls")) addEdge("contains", r[1], r[0]);
      continue;
    }
    for (const r of factRows(rel)) {
      let label;
      if (rel === "call_args") label = "arg " + r[1];
      if (rel === "func_params") label = "param " + r[3];
      addEdge(rel, r[spec.from], r[spec.to], label);
    }
  }
  for (const id of need) {
    if (!info.has(id)) {
      const t = S.text.get(id);
      put(id, "expr", t ? (t.length > 20 ? t.slice(0, 19) + "…" : t) : "#" + id);
    }
  }
  // named entities always shown even if unconnected
  for (const [id] of info) need.add(id);

  // keep old positions where possible so the layout doesn't jump
  const old = S.nodeById;
  S.nodes = [];
  S.nodeById = new Map();
  let i = 0;
  for (const id of need) {
    const meta = info.get(id);
    const prev = old.get(id);
    const seed = hash(id);
    const n = {
      id, kind: meta.kind, label: meta.label || "#" + id,
      x: prev ? prev.x : Math.cos(seed) * 220 + (seed % 97),
      y: prev ? prev.y : Math.sin(seed * 1.7) * 220 + (seed % 89),
      vx: 0, vy: 0, fixed: false,
    };
    S.nodes.push(n); S.nodeById.set(id, n); i++;
  }
  S.edges = edges.filter(e => S.nodeById.has(e.a) && S.nodeById.has(e.b));
  renderLegend();
  restartSim();
}

function hash(s) {
  let h = 2166136261;
  for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return Math.abs(h) % 10000;
}

function renderLegend() {
  const counts = {};
  for (const e of S.edges) counts[e.rel] = (counts[e.rel] || 0) + 1;
  const el = $("#legend");
  el.innerHTML = "";
  for (const [rel, spec] of Object.entries(EDGE_SPECS)) {
    const rows = rel === "contains" ? factRows("calls").length : factRows(rel).length;
    if (!rows) continue;
    const chip = document.createElement("div");
    chip.className = "chip" + (S.relOn[rel] ? "" : " off");
    chip.innerHTML = `<i style="background:${spec.colorLine || spec.color}"></i>${rel}<small>${counts[rel] || rows}</small>`;
    chip.onclick = () => { S.relOn[rel] = !S.relOn[rel]; buildGraph(); };
    el.appendChild(chip);
  }
}

// ---------- force layout + canvas ----------

const canvas = $("#graph"), ctx = canvas.getContext("2d");
const view = { x: 0, y: 0, k: 1 };
let alpha = 0, simRunning = false;

function restartSim() { alpha = 1; if (!simRunning) tick(); fitSoon(); }
let fitTimer = null;
function fitSoon() { clearTimeout(fitTimer); fitTimer = setTimeout(fit, 900); }

function tick() {
  simRunning = true;
  const N = S.nodes;
  const k = alpha;
  for (let i = 0; i < N.length; i++) {
    const a = N[i];
    for (let j = i + 1; j < N.length; j++) {
      const b = N[j];
      let dx = a.x - b.x, dy = a.y - b.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1) { dx = (i % 3) - 1 || 1; dy = (j % 3) - 1; d2 = 2; }
      const f = 2600 / d2 * k;
      const d = Math.sqrt(d2);
      dx /= d; dy /= d;
      a.vx += dx * f; a.vy += dy * f;
      b.vx -= dx * f; b.vy -= dy * f;
    }
  }
  for (const e of S.edges) {
    const a = S.nodeById.get(e.a), b = S.nodeById.get(e.b);
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.max(1, Math.hypot(dx, dy));
    const f = (d - 85) * 0.04 * k;
    a.vx += dx / d * f; a.vy += dy / d * f;
    b.vx -= dx / d * f; b.vy -= dy / d * f;
  }
  for (const n of N) {
    n.vx -= n.x * 0.003 * k; n.vy -= n.y * 0.003 * k;   // gentle centering
    if (!n.fixed) { n.x += n.vx; n.y += n.vy; }
    n.vx *= 0.6; n.vy *= 0.6;
  }
  alpha *= 0.985;
  draw();
  if (alpha > 0.02) requestAnimationFrame(tick);
  else simRunning = false;
}

function resize() {
  const r = canvas.parentElement.getBoundingClientRect();
  canvas.width = r.width * devicePixelRatio;
  canvas.height = r.height * devicePixelRatio;
  draw();
}
new ResizeObserver(resize).observe($("#graphPane"));

function draw() {
  const w = canvas.width, h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.translate(view.x, view.y);
  ctx.scale(view.k, view.k);

  const hl = S.highlight;
  const active = hl.size > 0;

  for (const e of S.edges) {
    const a = S.nodeById.get(e.a), b = S.nodeById.get(e.b);
    const spec = EDGE_SPECS[e.rel];
    const lit = !active || hl.has(e.a) || hl.has(e.b);
    ctx.globalAlpha = lit ? 0.65 : 0.06;
    ctx.strokeStyle = spec.colorLine || spec.color;
    ctx.setLineDash(spec.dash ? [4, 3] : []);
    ctx.lineWidth = 1.2 / view.k;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.max(1, Math.hypot(dx, dy));
    const rb = NODE_R[b.kind] + 3;
    const tx = b.x - dx / d * rb, ty = b.y - dy / d * rb;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(tx, ty); ctx.stroke();
    ctx.setLineDash([]);
    // arrowhead
    const ah = 5 / Math.sqrt(view.k);
    const ang = Math.atan2(dy, dx);
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - ah * Math.cos(ang - 0.42), ty - ah * Math.sin(ang - 0.42));
    ctx.lineTo(tx - ah * Math.cos(ang + 0.42), ty - ah * Math.sin(ang + 0.42));
    ctx.fillStyle = spec.colorLine || spec.color;
    ctx.fill();
    if (view.k > 1.15 && lit) {
      ctx.globalAlpha = 0.8;
      ctx.fillStyle = spec.colorLine || spec.color;
      ctx.font = `${9 / view.k * Math.min(view.k, 1.6)}px ${getComputedStyle(document.body).getPropertyValue("--mono")}`;
      ctx.fillText(e.label || e.rel, (a.x + tx) / 2 + 3, (a.y + ty) / 2 - 3);
    }
  }

  for (const n of S.nodes) {
    const lit = !active || hl.has(n.id);
    ctx.globalAlpha = lit ? 1 : 0.15;
    const r = NODE_R[n.kind];
    if (active && hl.has(n.id)) {
      ctx.shadowColor = "#e5c07b"; ctx.shadowBlur = 14;
    }
    ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 7);
    ctx.fillStyle = NODE_COLORS[n.kind];
    ctx.fill();
    ctx.shadowBlur = 0;
    if (S.indirect && S.indirect.has(n.id)) {   // indirect call: dashed ring
      ctx.strokeStyle = "#e5c07b"; ctx.lineWidth = 1.2 / view.k;
      ctx.setLineDash([3, 2]);
      ctx.beginPath(); ctx.arc(n.x, n.y, r + 3, 0, 7); ctx.stroke();
      ctx.setLineDash([]);
    }
    if (n === S.selected) {
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.6 / view.k;
      ctx.beginPath(); ctx.arc(n.x, n.y, r + 2.5, 0, 7); ctx.stroke();
    }
    if (view.k > 0.55) {
      ctx.fillStyle = lit ? "#c9cfda" : "#5a6170";
      ctx.font = `${10.5 / view.k * Math.min(view.k, 1.4)}px ${getComputedStyle(document.body).getPropertyValue("--mono")}`;
      ctx.fillText(n.label, n.x + r + 3, n.y + 3.5);
    }
  }
  ctx.globalAlpha = 1;
}

function fit() {
  if (!S.nodes.length) return;
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const n of S.nodes) {
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y);
  }
  const r = canvas.parentElement.getBoundingClientRect();
  const pad = 60;
  const k = Math.min(2, Math.min(r.width / (x1 - x0 + pad * 2), r.height / (y1 - y0 + pad * 2)));
  view.k = Math.max(0.15, k);
  view.x = r.width / 2 - (x0 + x1) / 2 * view.k;
  view.y = r.height / 2 - (y0 + y1) / 2 * view.k;
  draw();
}
$("#fitBtn").onclick = fit;
const mainLayout = $("#mainLayout");
function savedPaneWidth(key) {
  const width = Number(storage.getItem(key));
  return Number.isFinite(width) && width >= 10 && width <= 70 ? width : key.includes("source") ? 42 : 27;
}
mainLayout.style.setProperty("--source-width", `${savedPaneWidth("relic.sourcePaneWidth")}%`);
mainLayout.style.setProperty("--graph-width", `${savedPaneWidth("relic.graphPaneWidth")}%`);

function resizePane(kind, desiredWidth) {
  const total = mainLayout.clientWidth;
  if (!total) return;
  const other = (kind === "source" ? $("#graphPane") : $("#srcPane"))
    .getBoundingClientRect().width;
  const handles = $("#sourceResize").offsetWidth + $("#graphResize").offsetWidth;
  const minimum = Math.min(kind === "source" ? 180 : 220, total * 0.2);
  const middleMinimum = Math.min(240, total * 0.3);
  const maximum = Math.max(minimum, total - other - handles - middleMinimum);
  const percent = Math.max(minimum, Math.min(maximum, desiredWidth)) / total * 100;
  const variable = kind === "source" ? "--source-width" : "--graph-width";
  const storageKey = kind === "source" ? "relic.sourcePaneWidth" : "relic.graphPaneWidth";
  mainLayout.style.setProperty(variable, `${percent}%`);
  storage.setItem(storageKey, String(percent));
}

function setGraphCollapsed(collapsed) {
  $("#graphPane").classList.toggle("collapsed", collapsed);
  mainLayout.classList.toggle("graphCollapsed", collapsed);
  const button = $("#graphToggle");
  button.textContent = collapsed ? "⟨" : "⟩";
  button.title = collapsed ? "Expand graph" : "Collapse graph";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-expanded", String(!collapsed));
  storage.setItem("relic.graphCollapsed", collapsed ? "1" : "0");
  if (!collapsed) resizePane("source", $("#srcPane").getBoundingClientRect().width);
  requestAnimationFrame(resize);
}
$("#graphToggle").onclick = () =>
  setGraphCollapsed(!$("#graphPane").classList.contains("collapsed"));
setGraphCollapsed(storage.getItem("relic.graphCollapsed") !== "0");

for (const handle of document.querySelectorAll(".paneResize")) {
  const kind = handle.id === "sourceResize" ? "source" : "graph";
  const pane = kind === "source" ? $("#srcPane") : $("#graphPane");
  let startX = 0;
  let startWidth = 0;
  handle.addEventListener("pointerdown", event => {
    startX = event.clientX;
    startWidth = pane.getBoundingClientRect().width;
    handle.setPointerCapture(event.pointerId);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    event.preventDefault();
  });
  handle.addEventListener("pointermove", event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const delta = event.clientX - startX;
    resizePane(kind, startWidth + (kind === "source" ? delta : -delta));
  });
  const finish = () => {
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
  };
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
  handle.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const delta = event.key === "ArrowRight" ? 20 : -20;
    resizePane(kind, pane.getBoundingClientRect().width +
      (kind === "source" ? delta : -delta));
    event.preventDefault();
  });
}

function toWorld(mx, my) { return { x: (mx - view.x) / view.k, y: (my - view.y) / view.k }; }
function nodeAt(mx, my) {
  const p = toWorld(mx, my);
  for (let i = S.nodes.length - 1; i >= 0; i--) {
    const n = S.nodes[i];
    if (Math.hypot(n.x - p.x, n.y - p.y) <= NODE_R[n.kind] + 3 / view.k) return n;
  }
  return null;
}

let drag = null;
canvas.addEventListener("mousedown", ev => {
  const rect = canvas.getBoundingClientRect();
  const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
  const n = nodeAt(mx, my);
  drag = { n, sx: mx, sy: my, vx: view.x, vy: view.y, moved: false };
  if (n) { n.fixed = true; }
});
canvas.addEventListener("mousemove", ev => {
  const rect = canvas.getBoundingClientRect();
  const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
  if (drag) {
    const dx = mx - drag.sx, dy = my - drag.sy;
    if (Math.hypot(dx, dy) > 3) drag.moved = true;
    if (drag.n) {
      const p = toWorld(mx, my);
      drag.n.x = p.x; drag.n.y = p.y;
      if (!simRunning) { alpha = 0.12; tick(); } else alpha = Math.max(alpha, 0.12);
    } else {
      view.x = drag.vx + dx; view.y = drag.vy + dy; draw();
    }
    return;
  }
  const n = nodeAt(mx, my);
  canvas.style.cursor = n ? "pointer" : "grab";
  const tip = $("#tooltip");
  if (n) {
    const loc = S.loc.get(n.id);
    tip.innerHTML =
      `<b style="color:${NODE_COLORS[n.kind]}">${esc(n.label)}</b> <span class="k">${n.kind} · id ${n.id}</span>` +
      (S.text.get(n.id) ? `<br><code>${esc(S.text.get(n.id))}</code>` : "") +
      (loc ? `<br><span class="k">line ${loc.bl}:${loc.bc}</span>` : "");
    tip.style.display = "block";
    tip.style.left = (ev.clientX + 14) + "px";
    tip.style.top = (ev.clientY + 10) + "px";
  } else tip.style.display = "none";
});
window.addEventListener("mouseup", ev => {
  if (!drag) return;
  if (drag.n) drag.n.fixed = false;
  if (!drag.moved && drag.n) selectNode(drag.n.id);
  else if (!drag.moved && !drag.n) { selectNode(null); }
  drag = null;
});
canvas.addEventListener("wheel", ev => {
  ev.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
  const k2 = Math.min(6, Math.max(0.1, view.k * Math.exp(-ev.deltaY * 0.0012)));
  view.x = mx - (mx - view.x) * (k2 / view.k);
  view.y = my - (my - view.y) * (k2 / view.k);
  view.k = k2;
  draw();
}, { passive: false });

// ---------- selection + inspector ----------

// column indices with type Id for a relation, from the parsed schema.
// null means unknown (fall back to treating every column as a candidate).
function idCols(rel) {
  const m = (S.meta?.relations || []).find(r => r.name === rel);
  if (!m) return null;
  return m.args.map((a, i) => a[1] === "Id" ? i : -1).filter(i => i >= 0);
}

function selectNode(id) {
  if (id) reveal(S.loc.get(id));
  S.selected = id ? S.nodeById.get(id) : null;
  const insp = $("#inspector");
  if (!S.selected) { insp.style.display = "none"; paintSource(); draw(); return; }
  const n = S.selected;
  const rows = [];
  for (const [rel, rrows] of Object.entries(S.facts)) {
    if (rel === "locations" || rel === "expr_text") continue;
    const ids = idCols(rel);   // only match id-typed columns, not counts/flags
    for (const r of rrows) {
      const hit = ids ? ids.some(i => r[i] === id) : r.includes(id);
      if (hit) {
        const cells = r.map((v, i) => {
          const isId = ids ? ids.includes(i) : true;
          if (isId && v === id) return `<b>${esc(v)}</b>`;
          if (isId && S.nodeById.has(v)) return `<a class="idlink" data-id="${v}">${v}</a>`;
          return esc(v);
        });
        rows.push(`<span class="rel">${rel}</span>(${cells.join(", ")})`);
      }
    }
  }
  const loc = S.loc.get(id);
  insp.innerHTML =
    `<span class="close">✕ close</span>` +
    `<h4 style="color:${NODE_COLORS[n.kind]}">${esc(n.label)} <span style="color:var(--dim)">· ${n.kind} · id ${id}` +
    (loc ? ` · line ${loc.bl}` : "") + `</span></h4>` +
    `<div class="facts">${rows.join("<br>") || "no facts mention this id"}</div>`;
  insp.querySelector(".close").onclick = () => selectNode(null);
  insp.style.display = "block";
  paintSource();
  draw();
}
window.selectNode = selectNode;
document.addEventListener("click", ev => {
  const a = ev.target.closest("a.idlink");
  if (a) { selectNode(a.dataset.id); }
});

// ---------- source highlighting ----------

const srcEd = $("#src"), srcHl = $("#srcHl");
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}
function spanToRange(text, starts, loc) {
  if (loc.file !== fileName || loc.bl - 1 >= starts.length) return null;
  const s = starts[loc.bl - 1] + loc.bc - 1;
  let e = (loc.el - 1 < starts.length ? starts[loc.el - 1] : text.length) + loc.ec - 1;
  // clang's end points at the START of the last token; extend across it
  while (e < text.length && /[A-Za-z0-9_]/.test(text[e])) e++;
  if (e <= s) e = s + 1;
  return { s: Math.max(0, s), e: Math.min(text.length, e) };
}

function tokens(text) {
  const pattern = /\/\/[^\n]*|"(?:[^"\\]|\\.)*"|\b(?:void|int|return|if|else|while|for|char|struct|unsigned|static|const|float|double|long|typedef|symbol|number|Id)\b|[.#](?:include|decl|input|output|type)\b|\b\d+\b|\b[a-zA-Z_]\w*(?=\()/g;
  let html = "", pos = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    const kind = token.startsWith("//") ? "comment" : /^["0-9]/.test(token) ? "value" :
      text[match.index + token.length] === "(" ? "relation" : "keyword";
    html += esc(text.slice(pos, match.index)) + '<span class="'+kind+'">'+esc(token)+'</span>';
    pos = match.index + token.length;
  }
  return html + esc(text.slice(pos));
}

function paintSource() {
  const text = srcEd.value;
  const starts = lineStarts(text);
  // char class map; smaller (more specific) spans win, selection wins over results
  const cls = new Array(text.length).fill(null);
  const spans = [];
  for (const id of S.highlight) {
    const loc = S.loc.get(String(id));
    if (loc) { const r = spanToRange(text, starts, loc); if (r) spans.push({ ...r, c: "mk-res" }); }
  }
  if (S.selected) {
    const loc = S.loc.get(S.selected.id);
    if (loc) { const r = spanToRange(text, starts, loc); if (r) spans.push({ ...r, c: "mk-sel" }); }
  }
  if (chosenSite) {
    const range = spanToRange(text, starts, chosenSite);
    if (range) spans.push({...range, c:"mk-sel"});
  }
  spans.sort((a, b) => (b.e - b.s) - (a.e - a.s));   // biggest first, small overwrite
  for (const sp of spans) for (let i = sp.s; i < sp.e; i++) cls[i] = sp.c;
  let html = "", cur = null, buf = "";
  const flush = () => {
    if (!buf) return;
    html += cur ? `<mark class="${cur}">${esc(buf)}</mark>` : tokens(buf);
    buf = "";
  };
  for (let i = 0; i < text.length; i++) {
    if (cls[i] !== cur) { flush(); cur = cls[i]; }
    buf += text[i];
  }
  flush();
  srcHl.innerHTML = html + "\n";
  updateGutter();
  syncScroll();
}
function updateGutter() {
  const n = srcEd.value.split("\n").length;
  let nums = "";
  for (let i = 1; i <= n; i++) nums += i + "\n";
  $("#srcGutter").textContent = nums;
}
function syncScroll() {
  srcHl.scrollTop = srcEd.scrollTop; srcHl.scrollLeft = srcEd.scrollLeft;
  $("#srcGutter").scrollTop = srcEd.scrollTop;
}
srcEd.addEventListener("scroll", syncScroll);

srcEd.addEventListener("click", ev => {
  if (!(ev.ctrlKey || ev.metaKey)) return;
  const pos = srcEd.selectionStart;
  const text = srcEd.value, starts = lineStarts(text);
  let best = null, bestLen = 1e9;
  for (const [id, loc] of S.loc) {
    const r = spanToRange(text, starts, loc);
    if (r && pos >= r.s && pos < r.e && (r.e - r.s) < bestLen && S.nodeById.has(id)) {
      best = id; bestLen = r.e - r.s;
    }
  }
  if (best) selectNode(best);
});

// ---------- highlight plumbing ----------

function setHighlight(ids) {
  chosenSite = null;
  S.highlight = new Set([...ids].map(String).filter(id => S.nodeById.has(id) || S.loc.has(id)));
  paintSource();
  draw();
}

// collect node ids from result rows; `types` (when known) restricts the
// search to Id-typed columns so a line number 3 can't light up node 3
function idsFromRows(rows, types) {
  const out = [];
  for (const row of rows)
    row.forEach((v, i) => {
      if (types && types[i] !== "Id") return;
      if (/^\d+$/.test(v) && (S.nodeById.has(v) || S.loc.has(v))) out.push(v);
    });
  return out;
}

// ---------- query ----------

function renderTable(columns, rows, container, types) {
  const tbl = document.createElement("table");
  tbl.className = "rel";
  const cols = columns && columns.length ? columns : (rows[0] || []).map((_, i) => "c" + i);
  tbl.innerHTML = "<tr>" + cols.map(c => `<th>${esc(c)}</th>`).join("") + "</tr>";
  for (const row of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML = row.map((v, i) => {
      const isId = !types || types[i] === "Id";
      if (isId && /^\d+$/.test(v) && S.nodeById.has(v)) {
        const n = S.nodeById.get(v);
        return `<td><a class="idlink" data-id="${v}" title="${esc(n.label)}">${v}</a></td>`;
      }
      return `<td>${esc(v)}</td>`;
    }).join("");
    tr.addEventListener("click", ev => {
      if (ev.target.closest("a")) return;
      for (const other of tbl.rows) other.classList.remove("chosen");
      tr.classList.add("chosen");
      highlightRow(cols, row, types);
    });
    tbl.appendChild(tr);
  }
  container.appendChild(tbl);
}

// ---------- query debugger ----------

let availableRules = [];
let debugSteps = [];
let debugIndex = -1;
let debugBreakpoints = new Set();
let debugStopReason = "";
let rulesRequest = 0;
let activeRule = null;
let flowObserver = null;

function paintCode(editor, overlay, range) {
  const source = editor.value;
  if (range && range.start >= 0 && range.end > range.start && range.end <= source.length) {
    overlay.innerHTML = tokens(source.slice(0, range.start)) +
      `<mark>${esc(source.slice(range.start, range.end))}</mark>` +
      tokens(source.slice(range.end)) + "\n";
  } else {
    overlay.innerHTML = tokens(source) + "\n";
  }
  overlay.scrollTop = editor.scrollTop;
  overlay.scrollLeft = editor.scrollLeft;
}

function ruleStartIn(text) {
  if (!activeRule) return -1;
  const lines = text.split("\n");
  const start = lines.slice(0, activeRule.line - 1).reduce((n, line) => n + line.length + 1, 0);
  if (text.slice(start, start + activeRule.source.length) === activeRule.source) return start;
  return text.indexOf(activeRule.source);
}

function debugLineSteps() {
  const byLine = new Map();
  if (!activeRule) return byLine;
  const elements = debugSteps.length ? debugSteps : activeRule.elements || [];
  elements.forEach((step, index) => {
    if (typeof step.start !== "number") return;
    const line = activeRule.line + activeRule.source.slice(0, step.start).split("\n").length - 1;
    if (!byLine.has(line)) byLine.set(line, []);
    byLine.get(line).push(index);
  });
  return byLine;
}

function renderDebugGutter() {
  const editor = $("#trEd");
  const gutter = $("#trGutter");
  const byLine = debugLineSteps();
  const activeStep = debugSteps[debugIndex];
  const activeLine = activeStep && typeof activeStep.start === "number" ?
    activeRule.line + activeRule.source.slice(0, activeStep.start).split("\n").length - 1 : -1;
  gutter.replaceChildren();
  for (let line = 1, count = editor.value.split("\n").length; line <= count; line++) {
    const steps = byLine.get(line) || [];
    const marked = steps.some(index => debugBreakpoints.has(index));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "debugLine" + (steps.length ? " available" : "") +
      (marked ? " breakpoint" : "") + (line === activeLine ? " active" : "");
    button.textContent = String(line);
    button.title = steps.length ?
      `${marked ? "Remove" : "Set"} breakpoint on line ${line}` : `Line ${line}`;
    button.setAttribute("aria-label", button.title);
    if (steps.length) button.onclick = () => {
      if (steps.every(index => debugBreakpoints.has(index)))
        steps.forEach(index => debugBreakpoints.delete(index));
      else steps.forEach(index => debugBreakpoints.add(index));
      renderDebugGutter();
      updateDebugControls();
    };
    gutter.appendChild(button);
  }
  gutter.scrollTop = editor.scrollTop;
}

function showCodeStep(step) {
  const traceEditor = $("#trEd");
  const queryEditor = $("#qEd");
  const traceStart = ruleStartIn(traceEditor.value);
  const queryStart = ruleStartIn(queryEditor.value);
  const range = offset => offset < 0 ? null :
    { start: offset + step.start, end: offset + step.end };
  paintCode(traceEditor, $("#trHl"), range(traceStart));
  paintCode(queryEditor, $("#qHl"), range(queryStart));
  if (traceStart < 0 || typeof step.start !== "number") return;
  const line = traceEditor.value.slice(0, traceStart + step.start).split("\n").length - 1;
  const lineHeight = parseFloat(getComputedStyle(traceEditor).lineHeight);
  traceEditor.scrollTop = Math.max(0, line * lineHeight - traceEditor.clientHeight / 3);
  $("#trHl").scrollTop = traceEditor.scrollTop;
  $("#trGutter").scrollTop = traceEditor.scrollTop;
  if (queryStart >= 0) {
    const queryLine = queryEditor.value.slice(0, queryStart + step.start).split("\n").length - 1;
    queryEditor.scrollTop = Math.max(0, queryLine * lineHeight - queryEditor.clientHeight / 3);
    $("#qHl").scrollTop = queryEditor.scrollTop;
  }
}

for (const [editor, overlay] of [["#qEd", "#qHl"], ["#trEd", "#trHl"]]) {
  $(editor).addEventListener("scroll", () => {
    $(overlay).scrollTop = $(editor).scrollTop;
    $(overlay).scrollLeft = $(editor).scrollLeft;
    if (editor === "#trEd") $("#trGutter").scrollTop = $(editor).scrollTop;
  });
}

function clearDebug(keepBreakpoints = false) {
  if (flowObserver) { flowObserver.disconnect(); flowObserver = null; }
  debugSteps = [];
  debugIndex = -1;
  debugStopReason = "";
  if (!keepBreakpoints) debugBreakpoints.clear();
  $("#debugRestart").disabled = true;
  $("#debugPrev").disabled = true;
  $("#debugNext").disabled = true;
  $("#debugContinue").disabled = false;
  $("#debugContinue").title = "Start debugging";
  $("#debugContinue").setAttribute("aria-label", "Start debugging");
  $("#debugPosition").textContent = "No trace yet";
  $("#trOut").textContent = "Choose a rule, set breakpoints, then press ▶.";
  paintCode($("#qEd"), $("#qHl"), null);
  paintCode($("#trEd"), $("#trHl"), null);
  renderDebugGutter();
}

function updateDebugControls() {
  if (debugIndex < 0) {
    $("#debugContinue").disabled = false;
    $("#debugContinue").title = "Start debugging";
    $("#debugContinue").setAttribute("aria-label", "Start debugging");
    $("#debugPosition").textContent = "No trace yet";
    return;
  }
  const atEnd = debugIndex === debugSteps.length - 1;
  $("#debugRestart").disabled = debugIndex <= 0;
  $("#debugPrev").disabled = debugIndex <= 0;
  $("#debugNext").disabled = atEnd;
  $("#debugContinue").disabled = atEnd;
  $("#debugContinue").title = "Continue to the next breakpoint, first empty result, or end";
  $("#debugContinue").setAttribute("aria-label", "Continue debugging");
  $("#debugPosition").textContent = `Step ${debugIndex + 1} of ${debugSteps.length}` +
    (debugStopReason ? ` · ${debugStopReason}` : "");
}

async function refreshDebugRules() {
  const request = ++rulesRequest;
  const select = $("#debugRules");
  try {
    const rules = scanRules($("#trEd").value);
    if (!Array.isArray(rules)) throw new Error("rule list unavailable");
    if (request !== rulesRequest) return;
    availableRules = rules;
    select.replaceChildren();
    const first = document.createElement("option");
    first.value = "";
    first.textContent = rules.length ? `Choose a rule… (${rules.length})` : "No rules in Query editor";
    select.appendChild(first);
    rules.forEach((rule, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = `${rule.name} · line ${rule.line}`;
      select.appendChild(option);
    });
    const oldSource = activeRule?.source;
    const chosen = rules.findIndex(rule => rule.source === oldSource);
    const index = chosen >= 0 ? chosen : Math.max(0, rules.findIndex(r => r.name === "result"));
    activeRule = rules[index] || null;
    if (activeRule) select.value = String(index);
    renderDebugGutter();
  } catch (e) {
    if (request !== rulesRequest) return;
    select.replaceChildren();
    const option = document.createElement("option");
    option.textContent = "Could not parse the rules";
    select.appendChild(option);
  }
}

$("#debugRules").addEventListener("change", () => {
  stop();
  const rule = availableRules[Number($("#debugRules").value)];
  if (!rule || $("#debugRules").value === "") return;
  activeRule = rule;
  clearDebug();
});
$("#debugRefresh").onclick = refreshDebugRules;

function bindingOrigins(previous, current, row) {
  if (!previous) return [];
  const shared = previous.vars.map((name, index) => [index, current.vars.indexOf(name)])
    .filter(([, index]) => index >= 0);
  return previous.rows.flatMap((before, index) =>
    shared.every(([beforeCol, afterCol]) => before[beforeCol] === row[afterCol]) ? [index + 1] : []);
}

function renderBindings(step, container, previous) {
  if (!step.rows.length) {
    container.insertAdjacentHTML("beforeend", `<div class="note">No bindings</div>`);
    return null;
  }
  const table = document.createElement("table");
  table.className = "rel";
  const head = document.createElement("tr");
    for (const label of ["#", ...(previous ? ["from previous"] : []), ...(step.vars.length ? step.vars : ["match"])]) {
    const th = document.createElement("th");
    th.textContent = label;
    head.appendChild(th);
  }
  table.appendChild(head);
  step.rows.forEach((row, index) => {
    const tr = document.createElement("tr");
    tr.dataset.bindingRow = String(index);
    const number = document.createElement("td");
    number.textContent = `#${index + 1}`;
    tr.appendChild(number);
    if (previous) {
      const from = document.createElement("td");
      const origins = bindingOrigins(previous, step, row);
      from.textContent = origins.length ? origins.map(n => "#" + n).join(", ") : "not shown";
      tr.appendChild(from);
    }
    for (const [column, value] of row.entries()) {
      const cell = document.createElement("td");
      cell.dataset.bindingColumn = String(column);
      if (step.types[column] === "Id" && S.nodeById.has(value)) {
        const link = document.createElement("a");
        link.className = "idlink";
        link.dataset.id = value;
        link.textContent = value;
        cell.appendChild(link);
      } else cell.textContent = value;
      tr.appendChild(cell);
    }
    tr.addEventListener("click", ev => {
      if (!ev.target.closest("a")) setHighlight(idsFromRows([row], step.types));
    });
    table.appendChild(tr);
  });
  container.appendChild(table);
  if (step.rows.length < step.count) {
    const note = document.createElement("div");
    note.className = "note";
    note.textContent = `Showing ${step.rows.length} of ${step.count} bindings; origin labels use visible rows.`;
    container.appendChild(note);
  }
  return table;
}

function drawFlowLinks(panels, tables, lastStep, focusedCell, focusStep) {
  panels.querySelector("svg.flowLinks")?.remove();
  panels.querySelectorAll(".flowFocus").forEach(cell => cell.classList.remove("flowFocus"));
  if (!focusedCell) return;
  focusedCell.classList.add("flowFocus");
  const column = Number(focusedCell.dataset.bindingColumn);
  const name = debugSteps[focusStep].vars[column];
  if (!name) return;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.classList.add("flowLinks");
  const defs = document.createElementNS(ns, "defs");
  svg.appendChild(defs);
  const base = panels.getBoundingClientRect();
  const gaps = panels.querySelectorAll(".flowGap");
  const links = [];
  const collect = (stepIndex, active, backward) => {
    const before = debugSteps[stepIndex - 1];
    const after = debugSteps[stepIndex];
    const beforeTable = tables[stepIndex - 1];
    const afterTable = tables[stepIndex];
    const next = new Set();
    if (!beforeTable || !afterTable || !gaps[stepIndex - 1]) return next;
    const beforeCol = before.vars.indexOf(name);
    const afterCol = after.vars.indexOf(name);
    if (beforeCol < 0 || afterCol < 0) return next;
    for (const [afterRow, row] of after.rows.entries()) {
      if (links.length >= 24) break;
      const afterRowEl = afterTable.querySelector(`tr[data-binding-row="${afterRow}"]`);
      const target = afterRowEl?.querySelector(`td[data-binding-column="${afterCol}"]`);
      if (!target || (backward && !active.has(target))) continue;
      for (const origin of bindingOrigins(before, after, row)) {
        const beforeRow = beforeTable.querySelector(`tr[data-binding-row="${origin - 1}"]`);
        const source = beforeRow?.querySelector(`td[data-binding-column="${beforeCol}"]`);
        if (!source || (!backward && !active.has(source))) continue;
        links.push({ stepIndex, source, target, type: before.types[beforeCol] });
        next.add(backward ? source : target);
        if (links.length >= 24) break;
      }
    }
    return next;
  };
  let active = new Set([focusedCell]);
  for (let stepIndex = focusStep; stepIndex >= 1 && active.size; stepIndex--)
    active = collect(stepIndex, active, true);
  active = new Set([focusedCell]);
  for (let stepIndex = focusStep + 1; stepIndex <= lastStep && active.size; stepIndex++)
    active = collect(stepIndex, active, false);
  for (const link of links) {
    link.source.classList.add("flowFocus");
    link.target.classList.add("flowFocus");
  }

  const portRanks = (key, other) => {
    const groups = new Map();
    for (const link of links) {
      if (!groups.has(link[key])) groups.set(link[key], []);
      groups.get(link[key]).push(link);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => {
        const ar = a[other].getBoundingClientRect();
        const br = b[other].getBoundingClientRect();
        return (ar.left + ar.right) - (br.left + br.right) || links.indexOf(a) - links.indexOf(b);
      });
      group.forEach((link, rank) => {
        link[key === "source" ? "sourcePort" : "targetPort"] = (rank + 1) / (group.length + 1);
      });
    }
  };
  portRanks("source", "target");
  portRanks("target", "source");

  const byStep = new Map();
  for (const link of links) {
    if (!byStep.has(link.stepIndex)) byStep.set(link.stepIndex, []);
    byStep.get(link.stepIndex).push(link);
  }
  gaps.forEach(gap => { gap.style.height = "64px"; });
  const width = panels.scrollWidth;
  const height = panels.scrollHeight;
  if (!width || !height) return;
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const typeHues = { Id: 205, symbol: 135, number: 42, row: 275 };
  const shadeCounts = new Map();
  for (const [stepIndex, group] of byStep) {
    const gap = gaps[stepIndex - 1].getBoundingClientRect();
    const laneTop = gap.top - base.top + 5;
    const laneHeight = gap.height - 10;
    group.forEach((link, index) => {
      const a = link.source.getBoundingClientRect();
      const b = link.target.getBoundingClientRect();
      const x1 = a.left - base.left + a.width * link.sourcePort;
      const y1 = gap.top - base.top + 3;
      const x2 = b.left - base.left + b.width * link.targetPort;
      const y2 = gap.bottom - base.top - 3;
      const lane = laneTop + laneHeight * (index + 1) / (group.length + 1);
      const shade = shadeCounts.get(link.type) || 0;
      shadeCounts.set(link.type, shade + 1);
      const color = `hsl(${typeHues[link.type] ?? 190} 75% ${48 + (shade % 6) * 6}%)`;
      const marker = document.createElementNS(ns, "marker");
      marker.setAttribute("id", `flowArrowHead${stepIndex}_${index}`);
      marker.setAttribute("markerWidth", "7");
      marker.setAttribute("markerHeight", "7");
      marker.setAttribute("refX", "5");
      marker.setAttribute("refY", "3.5");
      marker.setAttribute("orient", "auto");
      const tip = document.createElementNS(ns, "path");
      tip.setAttribute("d", "M0 0 L7 3.5 L0 7 Z");
      tip.setAttribute("fill", color);
      marker.appendChild(tip);
      defs.appendChild(marker);
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", `M${x1} ${y1} L${x1} ${lane} L${x2} ${lane} L${x2} ${y2}`);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", "1.6");
      path.setAttribute("stroke-opacity", "0.85");
      path.setAttribute("marker-end", `url(#flowArrowHead${stepIndex}_${index})`);
      svg.appendChild(path);
    });
  }
  panels.appendChild(svg);
}

function showDebugStep() {
  const step = debugSteps[debugIndex];
  if (!step) return;
  updateDebugControls();
  renderDebugGutter();
  const out = $("#trOut");
  out.replaceChildren();
  const firstZero = debugSteps.findIndex((s, i) => !s.error && s.count === 0 &&
    (i === 0 || debugSteps[i - 1].count > 0));
  const panels = document.createElement("div");
  panels.className = "flowTables";
  const tables = [];
  for (let index = 0; index <= debugIndex; index++) {
    const part = debugSteps[index];
    if (index) {
      const gap = document.createElement("div");
      gap.className = "flowGap";
      panels.appendChild(gap);
    }
    const panel = document.createElement("div");
    panel.className = "flowPanel" + (index === debugIndex ? " active" : "");
    panel.dataset.stepIndex = String(index);
    const heading = document.createElement("h5");
    heading.textContent = `Step ${index + 1}: ${part.text}`;
    panel.appendChild(heading);
    const count = document.createElement("div");
    count.className = part.count ? "note" : "dies";
    count.textContent = part.error ? "This step has an error" :
      `${part.count} matching binding${part.count === 1 ? "" : "s"}`;
    if (part.count > part.rows.length) count.textContent += " (first 300 shown)";
    panel.appendChild(count);
    if (index === firstZero) {
      const note = document.createElement("div");
      note.className = "dies";
      note.textContent = "First step with no matching bindings.";
      panel.appendChild(note);
    }
    if (part.error) {
      const error = document.createElement("div");
      error.className = "console";
      error.textContent = part.error;
      panel.appendChild(error);
    } else tables[index] = renderBindings(part, panel, index ? debugSteps[index - 1] : null);
    panels.appendChild(panel);
  }
  out.appendChild(panels);
  if (flowObserver) flowObserver.disconnect();
  const defaultCell = tables[debugIndex]?.querySelector("td[data-binding-column]") || null;
  let focusedCell = defaultCell;
  let focusStep = debugIndex;
  const redraw = () => requestAnimationFrame(() =>
    drawFlowLinks(panels, tables, debugIndex, focusedCell, focusStep));
  flowObserver = new ResizeObserver(redraw);
  flowObserver.observe(panels);
  panels.addEventListener("pointerover", event => {
    const cell = event.target.closest("td[data-binding-column]");
    if (!cell || cell === focusedCell) return;
    focusedCell = cell;
    focusStep = Number(cell.closest(".flowPanel").dataset.stepIndex);
    redraw();
  });
  panels.addEventListener("pointerleave", () => {
    focusedCell = defaultCell;
    focusStep = debugIndex;
    redraw();
  });
  for (const panel of panels.querySelectorAll(".flowPanel")) panel.addEventListener("scroll", redraw);
  redraw();
  out.scrollTop = out.scrollHeight;
  showCodeStep(step);
  setHighlight(idsFromRows(step.rows, step.types));
}

async function runTrace() {
  if (!activeRule) await refreshDebugRules();
  if (!activeRule) { $("#trOut").textContent = "The Debug editor has no rule to run."; return; }
  clearDebug(true);
  const out = $("#trOut");
  out.textContent = "Running rule steps…";
  let result;
  try {
    const request = traceProgram(data, $("#trEd").value, activeRule.source, $("#useStdlib").checked);
    const outputs = await execute(request.program);
    if (!outputs) return;
    result = {steps: request.steps.map((step, i) => {
      const table = outputs["play_step_"+i];
      return {...step, count:table.total, rows:table.rows.slice(0, 300)};
    })};
  } catch (e) {
    out.textContent = e.message;
    return;
  }
  if (result.error) { out.textContent = result.error; return; }
  debugSteps = result.steps || [];
  if (!debugSteps.length) { out.textContent = "The rule has no body steps."; return; }
  debugBreakpoints = new Set([...debugBreakpoints].filter(index => index < debugSteps.length));
  const stop = nextDebugStop(-1);
  debugIndex = stop.index;
  debugStopReason = stop.reason;
  showDebugStep();
}
$("#debugRestart").onclick = () => {
  if (debugIndex > 0) { debugIndex = 0; debugStopReason = "start"; showDebugStep(); }
};
$("#debugPrev").onclick = () => {
  if (debugIndex > 0) { debugIndex--; debugStopReason = ""; showDebugStep(); }
};
$("#debugNext").onclick = () => {
  if (debugIndex + 1 < debugSteps.length) { debugIndex++; debugStopReason = ""; showDebugStep(); }
};
function nextDebugStop(fromIndex) {
  for (let index = fromIndex + 1; index < debugSteps.length; index++) {
    const firstEmpty = debugSteps[index].count === 0 &&
      (index === 0 || debugSteps[index - 1].count > 0);
    const emptyStop = $("#debugPauseEmpty").checked && firstEmpty;
    if (!debugBreakpoints.has(index) && !emptyStop && index < debugSteps.length - 1) continue;
    return { index, reason: debugBreakpoints.has(index) ? "breakpoint" :
      emptyStop ? "first empty result" : "end" };
  }
  return null;
}
function continueTrace() {
  const stop = nextDebugStop(debugIndex);
  if (!stop) return;
  debugIndex = stop.index;
  debugStopReason = stop.reason;
  showDebugStep();
}
$("#debugContinue").onclick = () => debugIndex < 0 ? runTrace() : continueTrace();

// ---------- AST tab ----------

const AST_KIND_HELP = {
  CompoundStmt: "braced block", IfStmt: "if statement", ForStmt: "for loop",
  WhileStmt: "while loop", ReturnStmt: "return statement", DeclStmt: "declaration",
  CallExpr: "function call", DeclRefExpr: "reference to a named declaration",
  ImplicitCastExpr: "conversion inserted by the compiler", ParenExpr: "parenthesized expression",
  IntegerLiteral: "integer literal", StringLiteral: "string literal",
  BinaryOperator: "binary operation", Assign: "assignment",
};

function renderAstTab() {
  const out = $("#astOut");
  out.replaceChildren();
  const kinds = new Map();
  for (const r of factRows("stmts")) kinds.set(r[0], r[1]);
  for (const r of factRows("exprs")) kinds.set(r[0], r[1]);

  const roles = new Map(factRows("stmt_role").map(r => [r[0] + ":" + r[1], r[2]]));
  const children = new Map();
  for (const rel of ["stmt_child", "expr_child"]) {
    for (const r of factRows(rel)) {
      if (!children.has(r[0])) children.set(r[0], []);
      const list = children.get(r[0]);
      if (!list.some(item => item.id === r[1]))
        list.push({ id: r[1], index: +r[2], role: roles.get(r[0] + ":" + r[1]) });
    }
  }
  for (const list of children.values()) list.sort((a, b) => a.index - b.index);

  function row(id, kind, code, role, index) {
    const el = document.createElement("div");
    el.className = "astRow";
    const add = (cls, value) => {
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = value;
      el.appendChild(span);
    };
    if (index !== undefined) add("astIndex", `[${index}] `);
    if (role) add("astRole", `[${role}] `);
    add("astKind", kind);
    if (code) add("astText", `  ${code.replace(/\s+/g, " ").slice(0, 100)}`);
    if (AST_KIND_HELP[kind]) add("astHint", `  — ${AST_KIND_HELP[kind]}`);
    const loc = S.loc.get(id);
    if (loc) add("astLoc", `  ${loc.bl}:${loc.bc}`);
    el.addEventListener("click", () => { reveal(S.loc.get(id)); setHighlight([id]); });
    return el;
  }

  function node(id, role, depth, ancestors, index) {
    const kind = kinds.get(id) || "Node";
    const code = S.text.get(id) || "";
    const descendants = children.get(id) || [];
    if (!descendants.length || ancestors.has(id)) {
      const leaf = row(id, kind, code, role, index);
      leaf.classList.add("astLeaf");
      return leaf;
    }
    const branch = document.createElement("details");
    branch.open = depth < 3;
    const summary = document.createElement("summary");
    summary.appendChild(row(id, kind, code, role, index));
    branch.appendChild(summary);
    const next = new Set(ancestors);
    next.add(id);
    for (const child of descendants)
      branch.appendChild(node(child.id, child.role, depth + 1, next, child.index));
    return branch;
  }

  const functions = new Map(factRows("functions").map(r => [r[0], r[1]]));
  const vars = new Map(factRows("variables").map(r => [r[0], r[1]]));
  const types = new Map(factRows("types").map(r => [r[0], r[1]]));
  const roots = factRows("blockscope").filter(r => r[1] === "0" && functions.has(r[2]));
  roots.sort((a, b) => (S.loc.get(a[0])?.bl || 0) - (S.loc.get(b[0])?.bl || 0));
  if (!roots.length) {
    out.textContent = "No function body was extracted from this source.";
    return;
  }
  for (const [body, , func] of roots) {
    const branch = document.createElement("details");
    branch.open = true;
    const summary = document.createElement("summary");
    summary.appendChild(row(func, "Function", functions.get(func), ""));
    branch.appendChild(summary);
    const params = factRows("func_params").filter(r => r[2] === func).sort((a, b) => +a[3] - +b[3]);
    for (const p of params) {
      const param = row(p[0], "Parameter", `${vars.get(p[0]) || "?"}: ${types.get(p[1]) || "?"}`, "");
      param.classList.add("astLeaf");
      branch.appendChild(param);
    }
    branch.appendChild(node(body, "body", 0, new Set()));
    out.appendChild(branch);
  }
}

for (const [button, open] of [["#astExpand", true], ["#astCollapse", false]]) {
  $(button).addEventListener("click", () => {
    for (const branch of document.querySelectorAll("#astOut details")) branch.open = open;
  });
}

// ---------- facts + schema tabs ----------

function renderFactsTab() {
  const sel = $("#factRel");
  const prev = sel.value;
  sel.innerHTML = "";
  const all = document.createElement("option");
  all.value = "__all__";
  all.textContent = "All facts";
  sel.appendChild(all);
  for (const rel of Object.keys(S.facts).sort()) {
    const o = document.createElement("option");
    o.value = rel; o.textContent = `${rel} (${S.facts[rel].length})`;
    sel.appendChild(o);
  }
  if (prev === "__all__" || S.facts[prev]) sel.value = prev;
  renderFactRel();
}
function renderFactRel() {
  const rel = $("#factRel").value;
  const out = $("#factsOut");
  out.innerHTML = "";
  if (!rel) return;
  if (rel === "__all__") {
    const names = Object.keys(S.facts).filter(name => S.facts[name].length).sort();
    const total = names.reduce((sum, name) => sum + S.facts[name].length, 0);
    $("#factCount").textContent = `${total} rows in ${names.length} relations`;
    for (const name of names) {
      const heading = document.createElement("h4");
      heading.textContent = `${name} (${S.facts[name].length})`;
      out.appendChild(heading);
      const meta = (S.meta?.relations || []).find(r => r.name === name);
      renderTable(meta ? meta.args.map(a => a[0]) : null, S.facts[name], out,
                  meta ? meta.args.map(a => a[1]) : null);
    }
    return;
  }
  const meta = (S.meta?.relations || []).find(r => r.name === rel);
  $("#factCount").textContent = meta ? meta.doc.split("\n")[0] : "";
  renderTable(meta ? meta.args.map(a => a[0]) : null, S.facts[rel], out,
              meta ? meta.args.map(a => a[1]) : null);
}
$("#factRel").addEventListener("change", renderFactRel);

// ---------- tabs, wiring, init ----------

for (const t of document.querySelectorAll("#tabs div")) {
  t.onclick = () => {
    document.querySelectorAll("#tabs div").forEach(x => x.classList.remove("active"));
    document.querySelectorAll(".tabPane").forEach(x => x.classList.remove("active"));
    t.classList.add("active");
    $("#tab-" + t.dataset.tab).classList.add("active");
    if (t.dataset.tab === "trace") refreshDebugRules();
    if (debugIndex >= 0 && (t.dataset.tab === "query" || t.dataset.tab === "trace"))
      requestAnimationFrame(() => { if (debugIndex >= 0) showCodeStep(debugSteps[debugIndex]); });
  };
}

for (const handle of document.querySelectorAll(".editorResize")) {
  const editor = handle.previousElementSibling;
  let startY = 0;
  let startHeight = 0;
  handle.addEventListener("pointerdown", ev => {
    startY = ev.clientY;
    startHeight = editor.getBoundingClientRect().height;
    handle.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  handle.addEventListener("pointermove", ev => {
    if (!handle.hasPointerCapture(ev.pointerId)) return;
    const max = Math.max(110, handle.parentElement.clientHeight - handle.offsetHeight - 80);
    const height = Math.min(max, Math.max(110, startHeight + ev.clientY - startY));
    editor.style.flex = `0 0 ${height}px`;
  });
}

const data = await fetch("./examples.json").then(r => {
  if (!r.ok) throw Error("Could not load examples");
  return r.json();
}).catch(error => {
  setStatus("Examples unavailable. Reload to try again.", "err");
  throw error;
});
S.meta = {relations:[...declarations(Object.values(data.includes).join("\n")).values()]};
let current, example, request, debugCopied;
const picker = $("#queryPicker"), scenario = $("#scenario"), editor = $("#qEd"), debug = $("#trEd");
const draftKey = () => "playground.v1." + current;

function openFile(name) {
  if (!Object.hasOwn(example.sources, name)) return;
  fileName = name;
  srcEd.value = example.sources[name];
  for (const button of $("#files").children)
    button.setAttribute("aria-pressed", String(button.textContent === name));
  paintSource();
}
function reveal(loc) {
  if (!loc?.file) return;
  if (fileName !== loc.file) openFile(loc.file);
  const height = parseFloat(getComputedStyle(srcEd).lineHeight);
  srcEd.scrollTop = Math.max(0, (loc.bl - 1) * height - srcEd.clientHeight / 3);
}
function highlightRow(cols, row, types) {
  const values = Object.fromEntries(cols.map((c,i) => [c,row[i]]));
  const ids = idsFromRows([row], types);
  setHighlight(ids);
  const file = values.file || values.includer_file;
  const line = Number(values.beg_line || values.line);
  if (!file || !line) {
    reveal(S.loc.get(ids[0]));
    return;
  }
  const col = Number(values.beg_col || 1);
  const span = [...S.loc.values()].find(s => s.file === file && s.bl === line && s.bc === col);
  reveal({file, bl:line});
  chosenSite = span || {file, bl:line, el:line, bc:col, ec:col};
  paintSource();
}
function stop() {
  request?.abort();
  request = null;
  $("#stop").hidden = true;
  setStatus("Ready");
}
async function execute(query) {
  stop();
  const controller = new AbortController();
  request = controller;
  const start = performance.now();
  $("#stop").hidden = false;
  setStatus("Running locally…");
  const values = Object.fromEntries([...$("#inputs").querySelectorAll("input")].map(e => [e.name,e.value]));
  try {
    const result = await evaluate(data, example, query, values, $("#useStdlib").checked, controller.signal);
    if (controller.signal.aborted) return;
    setStatus("Completed in " + Math.round(performance.now()-start) + " ms", "ok");
    return result;
  } catch (error) {
    if (controller.signal.aborted) return;
    setStatus("Query failed", "err");
    throw error;
  } finally {
    if (request === controller) {
      request = null;
      $("#stop").hidden = true;
    }
  }
}

async function runQuery() {
  const out = $("#qOut");
  out.textContent = "Running query…";
  setHighlight([]);
  try {
    const result = await execute(editor.value);
    if (!result) return;
    out.replaceChildren();
    for (const [name, table] of Object.entries(result)) {
      const title = document.createElement("h4");
      title.textContent = name + " · " + table.total + (table.total === 1 ? " row" : " rows") +
        (table.truncated ? " (first 2,000 shown)" : "");
      out.append(title);
      if (table.total) renderTable(table.columns, table.rows, out, table.types);
      else out.append("No rows matched. Try another test case or change the input.");
    }
    if (!out.childElementCount) out.textContent = "Add .output followed by the name of the relation to display.";
  } catch (error) {
    const diagnostic = document.createElement("div");
    diagnostic.className = "console";
    diagnostic.textContent = error.message;
    out.replaceChildren(diagnostic);
  }
}
function invalidate() {
  stop();
  clearDebug(true);
  setHighlight([]);
  $("#qOut").textContent = "Run the query to see updated results.";
}
function syncDebug(force = false) {
  if (force || debug.value === debugCopied) {
    debug.value = editor.value;
    activeRule = null;
    clearDebug();
    refreshDebugRules();
  }
  debugCopied = editor.value;
}
function chooseCase() {
  const chosen = example.cases[Number(scenario.value)];
  scenario.title = chosen.title;
  const inputs = $("#inputs");
  inputs.replaceChildren();
  for (const [name,value] of Object.entries(chosen.input)) {
    const label = document.createElement("label");
    label.textContent = name.replace("target_", "").replace("name","Target").replace("src","From").replace("dst","To");
    const input = document.createElement("input");
    input.value = value;
    input.name = name;
    input.addEventListener("input", invalidate);
    input.addEventListener("keydown", e => { if (e.key === "Enter") runQuery(); });
    label.append(input);
    inputs.append(label);
  }
  invalidate();
  document.querySelector('[data-tab="query"]').click();
  runQuery();
}
function chooseExample(name) {
  stop();
  current = name;
  example = data.examples[name];
  S.session = current;
  S.selected = null;
  S.highlight.clear();
  chosenSite = null;
  $("#inspector").style.display = "none";
  S.facts = Object.fromEntries(Object.entries(example.facts).map(([relation, text]) =>
    [relation, text ? text.replace(/\n$/, "").split("\n").map(row => row.split("\t")) : []]));
  files = new Map(S.facts.files);
  $("#files").replaceChildren();
  for (const name of Object.keys(example.sources)) {
    const tab = document.createElement("button");
    tab.textContent = name;
    tab.onclick = () => { chosenSite = null; openFile(name); };
    $("#files").append(tab);
  }
  $("#factTotal").textContent = Object.values(S.facts).reduce((n,r) => n+r.length,0) + " facts";
  buildGraph();
  openFile(Object.keys(example.sources)[0]);
  renderAstTab();
  renderFactsTab();
  editor.value = storage.getItem(draftKey()) ?? example.query;
  $("#useStdlib").checked = true;
  syncDebug(true);
  scenario.replaceChildren(...example.cases.map((c,i) => new Option(c.title, String(i))));
  chooseCase();
}
function filter() {
  const search = $("#querySearch").value.trim().toLowerCase();
  const names = Object.keys(data.examples).filter(name => name.includes(search));
  picker.replaceChildren(...names.map(name => new Option(name,name)));
  if (!names.includes(current)) picker.prepend(new Option(names.length ? "Select an example…" : "No matches",""));
  picker.value = names.includes(current) ? current : "";
}
$("#querySearch").oninput = filter;
$("#querySearch").onkeydown = event => {
  if (event.key === "Enter") {
    const match = [...picker.options].find(o => o.value);
    if (match) { picker.value = match.value; picker.onchange(); }
  }
};
picker.onchange = () => {
  if (!picker.value) return;
  const name = picker.value;
  $("#querySearch").value = "";
  chooseExample(name);
  filter();
};
scenario.onchange = chooseCase;
editor.oninput = () => {
  invalidate();
  syncDebug();
  try { storage.setItem(draftKey(),editor.value); } catch { setStatus("Draft storage unavailable", "err"); }
};
debug.oninput = () => { stop(); activeRule = null; clearDebug(); refreshDebugRules(); };
$("#runBtn").onclick = runQuery;
$("#reset").onclick = () => {
  editor.value = example.query;
  try { storage.setItem(draftKey(),example.query); } catch { /* Storage is optional. */ }
  syncDebug(true);
  chooseCase();
};
$("#stop").onclick = () => {
  stop();
  $("#qOut").textContent = "Stopped.";
  clearDebug(true);
};
$("#useStdlib").onchange = invalidate;
for (const el of [editor,debug]) el.onkeydown = e => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    if (el === editor) runQuery(); else runTrace();
  }
};
$("#help").onclick = () => $("#guide").showModal();
$("#closeHelp").onclick = () => $("#guide").close();
for (const tab of document.querySelectorAll("#tabs div")) {
  tab.tabIndex = 0;
  tab.setAttribute("role","button");
  tab.onkeydown = e => { if (e.key === "Enter" || e.key === " ") tab.click(); };
}
chooseExample("get_callers");
filter();
resize();
