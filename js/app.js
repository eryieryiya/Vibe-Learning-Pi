// app.js · 主程序（拆分第一阶段：基础件与向导已移出）
import { $, esc, openModal, closeModal, apiGet, apiPost } from "./core.js";
import { tourStart } from "./tour.js";


let cur = null, step = 0, allMode = false, busy = false;

const TONE = {
  main:  {fill:"#eef6f4", stroke:"#2f6f61", ink:"#1f4f45"},
  input: {fill:"#fdf3e7", stroke:"#b6653a", ink:"#8a4a26"},
  output:{fill:"#eef1fb", stroke:"#4457a8", ink:"#33418a"},
  warn:  {fill:"#fdeeee", stroke:"#b23b3b", ink:"#8f2c2c"},
  none:  {fill:"#f6f4ef", stroke:"#b9b2a6", ink:"#6b6358"},
  fresh: {fill:"#eef4fb", stroke:"#3f6ea8", ink:"#2c4d78"},
  weak:  {fill:"#fdeeee", stroke:"#b23b3b", ink:"#8f2c2c"},
  learning:{fill:"#fdf3e7", stroke:"#b6653a", ink:"#8a4a26"},
  mastered:{fill:"#eef6f4", stroke:"#2f6f61", ink:"#1f4f45"}
};


function nodeBox(n){
  const w = Math.min(260, Math.max(120, 44 + n.label.length * 16));
  return {w, h: n.plain ? 62 : 46};
}

function computeRanks(spec){
  const ids = spec.nodes.map(n => n.id);
  const r = {};
  if(spec.nodes.some(n => Number.isFinite(n.rank))){
    spec.nodes.forEach(n => { r[n.id] = Math.max(0, Math.min(7, Math.round(n.rank || 0))); });
    return r;
  }
  // 模型没给层级：按最长路径分层（环上的节点保持已有层级，不炸）
  const out = {}, indeg = {};
  ids.forEach(i => { out[i] = []; indeg[i] = 0; });
  (spec.edges || []).forEach(e => {
    if(out[e.from] && e.from !== e.to && out[e.from].indexOf(e.to) < 0){ out[e.from].push(e.to); indeg[e.to]++; }
  });
  ids.forEach(i => r[i] = 0);
  const q = ids.filter(i => indeg[i] === 0), seen = new Set(q);
  while(q.length){
    const u = q.shift();
    for(const v of out[u]){
      r[v] = Math.max(r[v], r[u] + 1);
      if(--indeg[v] === 0 && !seen.has(v)){ seen.add(v); q.push(v); }
    }
  }
  const maxr = Math.max(0, ...ids.map(i => r[i]));
  const linked = new Set();
  (spec.edges || []).forEach(e => { linked.add(e.from); linked.add(e.to); });
  ids.forEach(i => { if(!seen.has(i)) r[i] = maxr; });              // 环
  ids.forEach(i => { if(!linked.has(i)) r[i] = maxr + 1; });        // 孤立
  return r;
}

// 分层布局：模型只管「第几层、层内第几个」，坐标由这里算，所以不重叠、永远是同一种读法
function layout(spec){
  const pad = 46, gapX = 92, gapY = 36, minW = 880, minH = 520;
  const rank = computeRanks(spec);
  const seenAt = {};
  let k = 0;
  (spec.steps || []).forEach(st => (st.focus || []).forEach(id => { if(seenAt[id] === undefined) seenAt[id] = ++k; }));

  const cols = {};
  spec.nodes.forEach((n, i) => { (cols[rank[n.id]] = cols[rank[n.id]] || []).push({n, i}); });
  const ranks = Object.keys(cols).map(Number).sort((a, b) => a - b);
  ranks.forEach(r => cols[r].sort((a, b) => {
    const oa = Number.isFinite(a.n.order) ? a.n.order : (seenAt[a.n.id] || 50);
    const ob = Number.isFinite(b.n.order) ? b.n.order : (seenAt[b.n.id] || 50);
    return (oa - ob) || (a.i - b.i);
  }));

  const box = {}; spec.nodes.forEach(n => box[n.id] = nodeBox(n));
  const colW = {}, colH = {}, colBox = {};
  ranks.forEach(r => {
    colW[r] = Math.max(...cols[r].map(c => box[c.n.id].w));
    colBox[r] = Math.max(...cols[r].map(c => box[c.n.id].h));   // 同列统一高度，纵向节奏才齐
    const hs = cols[r].map(() => colBox[r]);
    colH[r] = hs.reduce((a, b) => a + b, 0) + gapY * (hs.length - 1);
  });

  const needW = ranks.reduce((a, r) => a + colW[r], 0) + gapX * (ranks.length - 1) + pad * 2;
  const needH = Math.max(...ranks.map(r => colH[r])) + pad * 2;
  const W = Math.max(minW, Math.round(needW)), H = Math.max(minH, Math.round(needH));

  const pos = {};
  let x = pad;
  ranks.forEach(r => {
    const cx = x + colW[r] / 2;
    let y = (H - colH[r]) / 2;
    cols[r].forEach(c => {
      const h = colBox[r];
      pos[c.n.id] = {cx, cy: y + h / 2, w: colW[r], h};
      y += h + gapY;
    });
    x += colW[r] + gapX;
  });
  return {pos, W, H};
}

function anchor(p, tx, ty){
  const dx = tx - p.cx, dy = ty - p.cy;
  if(!dx && !dy) return [p.cx, p.cy];
  const sx = dx ? (p.w / 2) / Math.abs(dx) : Infinity;
  const sy = dy ? (p.h / 2) / Math.abs(dy) : Infinity;
  const t = Math.min(sx, sy);
  return [p.cx + dx * t, p.cy + dy * t];
}

function render(){
  if(!cur) return;
  const spec = cur.spec;
  const L = layout(spec), pos = L.pos, W = L.W, H = L.H;
  const ids = Object.keys(pos);

  const steps = spec.steps;
  const cum = new Set();
  for(let i = 0; i <= step; i++) (steps[i].focus || []).forEach(id => cum.add(id));
  let current = allMode ? new Set(spec.nodes.map(n => n.id)) : new Set(steps[step].focus);
  if(turnFocus){
    const owned = (spec.nodes || []).filter(n => n.origin === turnFocus).map(n => n.id);
    if(owned.length) current = new Set(owned);
  }
  const visible = (allMode || turnFocus) ? new Set(spec.nodes.map(n => n.id)) : cum;
  const firstSeen = {};
  let ord = 0;
  steps.forEach(st => (st.focus || []).forEach(id => { if(firstSeen[id] === undefined) firstSeen[id] = ++ord; }));

  let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img">'
    + '<defs>'
    + '<marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse">'
    + '<path d="M0,0 L10,5 L0,10 z" fill="#a99f94"/></marker>'
    + '<marker id="ar-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse">'
    + '<path d="M0,0 L10,5 L0,10 z" fill="#2f6f61"/></marker>'
    + '</defs>';

  const placedLabels = [];
  (spec.edges || []).forEach((e, i) => {
    const a = pos[e.from], b = pos[e.to];
    if(!a || !b) return;
    if(!visible.has(e.from) || !visible.has(e.to)) return;
    const hot = current.has(e.from) && current.has(e.to);
    const st = anchor(a, b.cx, b.cy), en = anchor(b, a.cx, a.cy);
    const sx = st[0], sy = st[1];
    // 终点往回收 3px，让箭头尖贴住边框，而不是钻到框底下
    const len = Math.hypot(en[0] - sx, en[1] - sy) || 1;
    const ex = en[0] - (en[0] - sx) / len * 3, ey = en[1] - (en[1] - sy) / len * 3;

    let c1, c2;
    if(Math.abs(b.cx - a.cx) < 8){                       // 同列：从右侧绕行
      const side = a.w / 2 + 46;
      c1 = [sx + side, sy + (ey - sy) * 0.25];
      c2 = [ex + side, ey - (ey - sy) * 0.25];
    } else if(b.cx < a.cx){                              // 回指：向上拱
      const lift = Math.min(90, 34 + Math.abs(ey - sy) * 0.5);
      c1 = [sx - 40, sy - lift];
      c2 = [ex + 40, ey - lift];
    } else {                                             // 从左到右：S 形
      const dx = (ex - sx) * 0.5;
      c1 = [sx + dx, sy];
      c2 = [ex - dx, ey];
    }

    const mkBez = (p1, p2) => t => {
      const it = 1 - t;
      return [it*it*it*sx + 3*it*it*t*p1[0] + 3*it*t*t*p2[0] + t*t*t*ex,
              it*it*it*sy + 3*it*it*t*p1[1] + 3*it*t*t*p2[1] + t*t*t*ey];
    };
    // 连线不许从别的方框里穿过去（跨两列时最容易发生）
    const crosses = (fn) => {
      for(let i = 1; i < 26; i++){
        const q = fn(i / 26);
        for(const id of ids){
          if(id === e.from || id === e.to) continue;
          const p = pos[id];
          if(q[0] > p.cx - p.w/2 - 4 && q[0] < p.cx + p.w/2 + 4 &&
             q[1] > p.cy - p.h/2 - 4 && q[1] < p.cy + p.h/2 + 4) return true;
        }
      }
      return false;
    };
    let ctrl = [c1, c2];
    let bez = mkBez(ctrl[0], ctrl[1]);
    if(crosses(bez)){
      const tops = ids.map(id => pos[id].cy - pos[id].h / 2);
      const bots = ids.map(id => pos[id].cy + pos[id].h / 2);
      const lead = Math.min(110, Math.max(46, Math.abs(ex - sx) * 0.32));
      const lanes = [Math.min(H - 24, Math.max(...bots) + 36),     // 从所有框下面绕
                     Math.max(24, Math.min(...tops) - 36)];        // 或从上面绕
      for(const ly of lanes){
        const p1 = [sx + lead, ly], p2 = [ex - lead, ly];
        const cand = mkBez(p1, p2);
        if(!crosses(cand)){ ctrl = [p1, p2]; bez = cand; break; }
      }
    }

    s += '<g data-edge="' + i + '" data-from="' + esc(e.from) + '" data-to="' + esc(e.to) + '" style="opacity:' + (hot ? 1 : 0.45) + '">'
      + '<path d="M' + sx + ',' + sy + ' C' + ctrl[0][0] + ',' + ctrl[0][1] + ' ' + ctrl[1][0] + ',' + ctrl[1][1] + ' ' + ex + ',' + ey
      + '" fill="none" stroke="' + (hot ? '#7fb3a5' : '#c6bcb1') + '" stroke-width="' + (hot ? 2.2 : 1.4)
      + '" marker-end="url(#' + (hot ? 'ar-hot' : 'ar') + ')"/>';

    if(e.label){
      const ang0 = t => { const p1 = bez(t), p0 = bez(Math.max(0, t - 0.02)); return Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) || 0; };
      const w = e.label.length * 12.5 + 8, hh = 15;
      const pen = (x, y) => {
        let acc = 0;
        for(const id of ids){
          const p = pos[id];
          const ox = Math.min(x + w/2, p.cx + p.w/2) - Math.max(x - w/2, p.cx - p.w/2);
          const oy = Math.min(y + hh, p.cy + p.h/2) - Math.max(y - hh, p.cy - p.h/2);
          if(ox > 0 && oy > 0) acc += Math.min(ox, oy);
        }
        // 和已经放好的标签也别撞
        for(const L of placedLabels){
          const ox = Math.min(x + w/2, L.x + L.w/2) - Math.max(x - w/2, L.x - L.w/2);
          const oy = Math.min(y + hh, L.y + L.hh) - Math.max(y - hh, L.y - L.hh);
          if(ox > 0 && oy > 0) acc += 4 + Math.min(ox, oy);
        }
        return acc;
      };
      let best = null;
      for(const t of [0.5, 0.58, 0.44, 0.66, 0.36, 0.72, 0.28]){
        const ang = ang0(t), px = bez(t)[0], py = bez(t)[1];
        for(const off of [12, 20, 28]){
          const lx = px - Math.sin(ang) * off, ly = py + Math.cos(ang) * off;
          if(lx - w/2 < 6 || lx + w/2 > W - 6 || ly < 12 || ly > H - 6) continue;
          const sc = pen(lx, ly);
          if(!best || sc < best.sc) best = {x:lx, y:ly, sc:sc};
          if(sc === 0) break;
        }
        if(best && best.sc === 0) break;
      }
      if(!best){ const ang = ang0(0.36), q = bez(0.36); best = {x: q[0] - Math.sin(ang)*12, y: q[1] + Math.cos(ang)*12, sc: 0}; }
      placedLabels.push({x: best.x, y: best.y, w: w, hh: hh});
      s += '<text class="edge-label" x="' + best.x + '" y="' + best.y + '" text-anchor="middle" style="font-weight:' + (hot ? 600 : 400) + '">'
        + '<tspan style="paint-order:stroke;stroke:#fff;stroke-width:5px;stroke-linejoin:round">' + esc(e.label) + '</tspan></text>';
    }
    s += '</g>';
  });

  spec.nodes.forEach(n => {
    if(!visible.has(n.id)) return;
    const p = pos[n.id], t = TONE[n.tone] || TONE.main;
    const hot = current.has(n.id);
    const x = p.cx - p.w/2, y = p.cy - p.h/2;
    s += '<g data-node="' + esc(n.id) + '" style="opacity:' + (hot ? 1 : 0.42) + '">'
      + '<rect x="' + x + '" y="' + y + '" width="' + p.w + '" height="' + p.h + '" rx="12"'
      + ' fill="' + t.fill + '" stroke="' + t.stroke + '" stroke-width="' + (hot ? 2 : 1) + '"/>';
    if(hot && firstSeen[n.id] !== undefined){
      s += '<circle cx="' + (x + 6) + '" cy="' + (y + 7) + '" r="9.5" fill="' + t.stroke + '"/>'
        + '<text x="' + (x + 6) + '" y="' + (y + 11) + '" text-anchor="middle"'
        + ' style="font:600 11px -apple-system,\'PingFang SC\',sans-serif;fill:#fff">' + firstSeen[n.id] + '</text>';
    }
    s += '<text class="node-label" x="' + p.cx + '" y="' + (y + (n.plain ? 29 : p.h / 2 + 5)) + '" text-anchor="middle" fill="' + t.ink + '">' + esc(n.label) + '</text>';
    if(n.plain)
      s += '<text class="node-plain" x="' + p.cx + '" y="' + (y + 48) + '" text-anchor="middle">' + esc(n.plain) + '</text>';
    s += '</g>';
  });
  s += '</svg>';
  $("#canvas").innerHTML = s;
  $("#cap").textContent = allMode ? (spec.summary || "全图") : (spec.steps[step].caption || "—");
  $("#pn").textContent = allMode ? "全图" : ("第 " + (step + 1) + " / " + spec.steps.length + " 页");
  $("#dots").innerHTML = spec.steps.map((_, i) =>
    '<span class="dot ' + ((!allMode && i === step) ? 'on' : '') + '" data-i="' + i + '"></span>').join("");
  document.querySelectorAll(".dot").forEach(d => d.onclick = () => { allMode = false; step = +d.dataset.i; render(); });
  renderExplain();
  if(typeof renderLoop === "function") renderLoop();
  document.querySelectorAll("#canvas [data-node]").forEach(g => {
    g.style.cursor = "pointer";
    g.addEventListener("click", () => {
      const n = (spec.nodes || []).find(x => x.id === g.dataset.node);
      if(!n) return;
      if(cur.isCourse){ courseNodeClick(n); return; }
      if(n.label) showTerm(n.label);
    });
  });
}

function svgMarkup(){
  const svg = document.querySelector('#canvas svg');
  if(!svg) return null;
  const clone = svg.cloneNode(true);
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", 1000); clone.setAttribute("height", 620);
  return '<?xml version="1.0" encoding="UTF-8"?>' + String.fromCharCode(10)
    + new XMLSerializer().serializeToString(clone);
}

async function svgToPng(scale){
  scale = scale || 2;
  const markup = svgMarkup();
  if(!markup) return null;
  const url = URL.createObjectURL(new Blob([markup], {type:"image/svg+xml;charset=utf-8"}));
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
  const c = document.createElement("canvas");
  c.width = 1000 * scale; c.height = 620 * scale;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return c.toDataURL("image/png");
}

async function exportLongPng(){
  if(!cur) return;
  const keepStep = step, keepAll = allMode;
  const shots = [];
  try{
    for(let i = 0; i < cur.spec.steps.length; i++){
      step = i; allMode = false; render();
      const svg = document.querySelector("#canvas svg");
      if(!svg) continue;
      const vb = svg.viewBox.baseVal;
      shots.push({markup: new XMLSerializer().serializeToString(svg),
                  w: vb.width, h: vb.height,
                  cap: cur.spec.steps[i].caption || ("第 " + (i + 1) + " 页")});
    }
  }finally{
    step = keepStep; allMode = keepAll; render();
  }
  if(!shots.length) return;
  const scale = 1.6, capH = 54, gap = 18, margin = 24;
  const W = Math.max(...shots.map(s => s.w));
  const H = shots.reduce((a, s) => a + s.h * scale + capH + gap, margin * 2);

  const c = document.createElement("canvas");
  c.width = Math.round(W * scale + margin * 2);
  c.height = Math.round(H);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fbfaf7"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#23201c";
  ctx.font = "600 20px 'PingFang SC','Microsoft YaHei',sans-serif";
  ctx.fillText(cur.spec.title || cur.question || "", margin, 34);

  let y = margin + 26;
  for(const s of shots){
    const url = URL.createObjectURL(new Blob([s.markup], {type:"image/svg+xml;charset=utf-8"}));
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const dw = s.w * scale, dh = s.h * scale;
    ctx.drawImage(img, margin, y, dw, dh);
    ctx.fillStyle = "#5f574d";
    ctx.font = "13px 'PingFang SC','Microsoft YaHei',sans-serif";
    ctx.fillText(s.cap.slice(0, 60), margin, y + dh + 22);
    ctx.strokeStyle = "#e6e1d8"; ctx.beginPath();
    ctx.moveTo(margin, y + dh + 34); ctx.lineTo(margin + dw, y + dh + 34); ctx.stroke();
    URL.revokeObjectURL(url);
    y += dh + capH + gap;
  }
  const a = document.createElement("a");
  a.href = c.toDataURL("image/png");
  a.download = ((cur.spec.title || "vibe-pi").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40)) + "-全篇.png";
  document.body.appendChild(a); a.click(); a.remove();
}

function fileName(ext){
  const base = ((cur && (cur.spec.title || cur.question)) || "vibe-pi")
    .replace(/[\/:*?"<>|]/g, "_").slice(0, 40);
  return base + "-" + (allMode ? "all" : "p" + (step + 1)) + "." + ext;
}

function saveHref(href, name){
  const a = document.createElement("a");
  a.href = href; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}

const PH = "\u0001PH";
function renderDetailMd(text){
  if(!text) return "";
  if(typeof marked === "undefined" || typeof katex === "undefined"){
    return "<p>" + esc(text) + "</p>";
  }
  const stash = [];
  let t = String(text);
  // 先护住代码块，再抽公式，最后才交给 Markdown——顺序反了会把下标当强调语法吃掉
  t = t.replace(/```[\s\S]*?```/g, m => { stash.push({type: "code", body: m}); return PH + (stash.length - 1) + "\u0002"; });
  t = t.replace(/\$\$([\s\S]+?)\$\$/g, (m, e) => { stash.push({type: "display", body: e}); return PH + (stash.length - 1) + "\u0002"; });
  t = t.replace(/\$([^$\n]+?)\$/g, (m, e) => { stash.push({type: "inline", body: e}); return PH + (stash.length - 1) + "\u0002"; });

  let html;
  try{
    html = marked.parse(t, {breaks: true, gfm: true});
  }catch(e){
    return "<p>" + esc(text) + "</p>";
  }
  // 模型产出先消毒；KaTeX 结果由本地生成，稍后单独插入
  html = (window.DOMPurify ? DOMPurify.sanitize(html, {USE_PROFILES: {html: true},
      FORBID_TAGS: ["img","iframe","style","form","input","button","object","embed","svg"],
      FORBID_ATTR: ["style","onerror","onload","onclick"]}) : html);
  html = html.replace(/\u0001PH(\d+)\u0002/g, (m, i) => {
    const item = stash[+i];
    if(!item) return "";
    if(item.type === "code") return esc(item.body).replace(/^```[a-z]*\n?|\n?```$/g, "");
    try{
      return katex.renderToString(item.body, {displayMode: item.type === "display", throwOnError: false, trust: false});
    }catch(e){
      return '<code>' + esc(item.body) + '</code>';
    }
  });
  return '<div class="md">' + html + '</div>';
}

async function editStep(){
  if(!cur) return;
  const st = (cur.spec.steps || [])[step] || {};
  openModal("编辑第 " + (step + 1) + " 页正文",
    '<textarea class="answer" id="editTa" style="min-height:340px;font-family:ui-monospace,Consolas,monospace;font-size:13px">'
    + esc(st.detail || "") + '</textarea>'
    + '<div class="placeholder-note" style="margin-top:8px">支持 Markdown 与 <code>$公式$</code>。'
    + '保存后这一页记为「你手改过」，自动修订不再覆盖它。</div>',
    '<button class="btn primary" id="saveEdit">保存</button>');
  $("#saveEdit").onclick = async () => {
    const detail = $("#editTa").value;
    $("#saveEdit").disabled = true; $("#saveEdit").textContent = "保存中…";
    const r = await fetch("/api/edit", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: cur.id, index: step, detail: detail})});
    const d = await r.json();
    const keep = step;
    if(d.ok){ await open(cur.id); step = Math.min(keep, cur.spec.steps.length - 1); render(); $("#modal").classList.remove("on"); }
    else { $("#saveEdit").disabled = false; $("#saveEdit").textContent = "保存"; }
  };
}

async function showEdits(){
  if(!cur) return;
  const d = await (await fetch("/api/edits/" + encodeURIComponent(cur.id))).json();
  const list = (d.edits || []).slice().reverse();
  const srcName = {turn: "追问", critic: "质检", daily: "每日复检", user: "你手改", rollback: "回滚"};
  openModal("修订记录 · " + list.length + " 条",
    list.length ? list.map(e =>
      '<div class="edit-line"><b>第 ' + (e.stepIndex + 1) + ' 页</b><span>' + esc(srcName[e.source] || e.source)
      + '</span><span>' + new Date((e.at || 0) * 1000).toLocaleString("zh-CN") + '</span></div>'
      + '<div class="diffbox before">' + esc((e.before || "").slice(0, 300)) + '</div>'
      + '<div class="diffbox after">' + esc((e.after || "").slice(0, 300)) + '</div>'
      + (e.reason ? '<div class="placeholder-note" style="margin:-2px 0 12px">原因：' + esc(e.reason) + '</div>' : "")
    ).join("") : '<div class="placeholder-note">还没有改动记录。</div>',
    "");
}

function renderExplain(){
  if(!cur){ return; }
  const spec = cur.spec, cap = $("#excap"), body = $("#exbody"), pts = $("#expoints");
  if(allMode){
    cap.textContent = spec.summary || "全图";
    body.textContent = "这是完整结构。点「下一步」回到逐页讲解。";
    pts.innerHTML = "";
    return;
  }
  const st = (spec.steps || [])[step] || {};
  cap.textContent = st.caption || ("第 " + (step + 1) + " 页");
  const missing = !st.detail;
  if(missing){
    body.innerHTML = '<span class="placeholder-note">这一页没有详细讲解。点「补详解」让模型按现有骨架补写，结构不会变。</span>';
  }else{
    body.innerHTML = renderDetailMd(st.detail) + (st.editedBy === "user" ? '<div class="placeholder-note" style="margin-top:8px">✎ 这一页你手改过</div>' : "");
  }
  const eb = $("#expandBtn");
  if(eb) eb.style.display = missing ? "inline-flex" : "none";
  pts.innerHTML = (st.points || []).map(t => '<li>' + esc(t) + '</li>').join("");
}

$("#modalClose").onclick = closeModal;
$("#modal").onclick = e => { if(e.target.id === "modal") closeModal(); };

async function showNote(){
  if(!cur) return;
  const r = await fetch("/api/note/" + encodeURIComponent(cur.id) + ".md");
  const txt = await r.text();
  openModal("笔记",
    '<pre class="md">' + esc(txt) + '</pre>',
    '<a class="btn" href="/api/note/' + encodeURIComponent(cur.id) + '.md" download>下载 .md</a>'
    + '<button class="btn" id="editNote">写下我的理解</button>');
  const eb = $("#editNote");
  if(eb) eb.onclick = editMyNote;
}

async function editMyNote(){
  const rec = await (await fetch("/api/topic/" + cur.id)).json();
  openModal("我的理解",
    '<div class="placeholder-note" style="margin-bottom:8px">用自己的话复述一遍，会追加到笔记末尾。</div>'
    + '<textarea class="answer" id="myta" placeholder="例如：散射强度跟波长的四次方成反比，所以蓝光被散得最多……">'
    + esc(rec.myNote || "") + '</textarea>',
    '<button class="btn primary" id="saveNote">保存</button>');
  $("#saveNote").onclick = async () => {
    const text = $("#myta").value;
    const r = await fetch("/api/mynote", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: cur.id, text})});
    const d = await r.json();
    $("#modalBody").innerHTML = '<div class="ref">已保存（' + (d.length || 0) + " 字），会出现在笔记的「我的理解」一节。</div>";
    $("#modalFoot").innerHTML = '<button class="btn" id="backNote">看笔记</button>';
    $("#backNote").onclick = showNote;
  };
}

let quizState = null;

async function startQuiz(topicId){
  const id = topicId || (cur && cur.id);
  if(!id) return;
  const rec = await (await fetch("/api/topic/" + id)).json();
  const quiz = (rec.spec && rec.spec.quiz) || [];
  if(!quiz.length){
    openModal("自测", '<div class="placeholder-note">这条没有自测题。点「补详解」可以补上，或重新画一条。</div>', "");
    return;
  }
  quizState = {id: id, quiz: quiz, i: 0, done: false};
  renderQuiz();
}

function renderQuiz(){
  const q = quizState.quiz[quizState.i];
  quizState.done = false;
  openModal("自测 · 第 " + (quizState.i + 1) + " / " + quizState.quiz.length + " 题",
    '<div class="qblock">' + esc(q.q) + '</div>'
    + '<textarea class="answer" id="qa" placeholder="先自己答。想不起来也写下想到的——这比直接看答案有用。"></textarea>'
    + '<div id="refBox"></div>',
    '<button class="btn primary" id="showRef">交卷看评价</button>');
  const ta = $("#qa"); if(ta) ta.focus();
  $("#showRef").onclick = submitAnswer;
}

// 复盘或改期之后重新读一次当前话题：闭环条的「测 / 复」与到期列表要立刻反映服务端状态
async function refreshCur(){
  if(!cur || cur.isCourse) return;
  const id = cur.id;
  try{
    const r = await (await fetch("/api/topic/" + encodeURIComponent(id))).json();
    if(cur && cur.id === id){
      Object.assign(cur, r);
      renderLoop();
    }
  }catch(e){}
  loadDue();
}

async function submitAnswer(){
  if(!quizState || quizState.done) return;
  quizState.done = true;
  const q = quizState.quiz[quizState.i];
  const answer = $("#qa") ? $("#qa").value : "";
  const btn = $("#showRef");
  btn.disabled = true; btn.textContent = "评分中…";
  $("#refBox").innerHTML = '<div class="placeholder-note">模型正在对照参考答案判分，通常 3–8 秒。</div>';

  let d = null;
  try{
    const r = await fetch("/api/review", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: quizState.id, qIndex: quizState.i, answer: answer})});
    d = await r.json();
  }catch(e){ d = {ok:false}; }

  const refHTML = '<div class="ref"><b>参考答案：</b>' + esc(q.a) + '</div>';
  if(d && d.ok && d.source === "auto"){
    const cls = "s" + d.score;
    let g = '<div class="grade"><span class="sc ' + cls + '">' + d.score + ' 分</span>'
      + '<b>' + esc(d.verdict || "") + '</b>';
    if(d.missing && d.missing.length){
      g += '<div style="margin-top:6px"><b>漏了：</b></div><ul>'
        + d.missing.map(m => '<li>' + esc(m) + '</li>').join("") + '</ul>';
    }
    if(d.correction) g += '<div style="margin-top:6px"><b>纠正：</b>' + esc(d.correction) + '</div>';
    if(d.intervalDays){
      g += '<div style="margin-top:6px;color:#8a8178">本轮答完，下次 ' + d.intervalDays + ' 天后复盘</div>';
    }else if(d.total && d.answered != null && d.answered < d.total){
      g += '<div style="margin-top:6px;color:#8a8178">本轮 ' + d.answered + '/' + d.total + ' 题，答完统一排期</div>';
    }
    g += '</div>';
    $("#refBox").innerHTML = refHTML + g;
    refreshCur();
    setFooter([["下一题", nextQuestion], ["我自己判断", () => offerSelfScore(q, answer)]]);
  }else{
    $("#refBox").innerHTML = refHTML
      + '<div class="placeholder-note" style="margin-top:10px">自动评分暂时不可用，请自己评。</div>';
    offerSelfScore(q, answer);
    refreshCur();
  }
}

function setFooter(items){
  const foot = $("#modalFoot");
  foot.innerHTML = "";
  items.forEach(([label, fn]) => {
    const b = document.createElement("button");
    b.className = "btn" + (label === "下一题" ? " primary" : "");
    b.textContent = label;
    b.onclick = fn;
    foot.appendChild(b);
  });
}

function offerSelfScore(q, answer){
  setFooter([["1 没想起来", () => sendSelfScore(1, answer)],
             ["2 有卡顿", () => sendSelfScore(2, answer)],
             ["3 顺畅", () => sendSelfScore(3, answer)]]);
}

async function sendSelfScore(score, answer){
  await fetch("/api/review", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({id: quizState.id, qIndex: quizState.i, answer: answer, selfScore: score})});
  await refreshCur();
  nextQuestion();
}

async function nextQuestion(){
  quizState.i++;
  if(quizState.i < quizState.quiz.length){ renderQuiz(); return; }
  const r = await (await fetch("/api/topic/" + quizState.id)).json();
  if(cur && cur.id === quizState.id){ Object.assign(cur, r); renderLoop(); }
  const when = r.nextReviewAt ? new Date(r.nextReviewAt * 1000).toLocaleString("zh-CN") : "—";
  openModal("这一轮复盘完成",
    '<div class="ref">共 ' + quizState.quiz.length + ' 题。系统建议下次：<b>' + when + '</b>'
    + '<br>间隔 ' + (r.intervalDays || 1) + ' 天，累计复盘 ' + ((r.reviews || []).length) + ' 次。</div>'
    + '<div style="margin-top:14px"><b style="font-size:13px">下次什么时候问我，你定：</b></div>'
    + '<div class="scorebar" id="schedRow">'
    + '<button class="btn" data-d="1">明天</button>'
    + '<button class="btn" data-d="3">3 天后</button>'
    + '<button class="btn" data-d="7">一周后</button>'
    + '<button class="btn" data-d="30">一个月后</button>'
    + '<input type="date" id="schedDate" style="padding:6px 10px;border:1px solid var(--line);border-radius:10px;font:inherit">'
    + '<button class="btn" id="schedPick">用这个日期</button></div>'
    + '<div id="schedMsg" class="placeholder-note" style="margin-top:8px"></div>'
    + '<div class="placeholder-note" style="margin-top:10px">评分由模型对照参考答案给出（rubric v1）。不认同就点「我自己判断」覆盖，这些样本用来校准标准。间隔策略可以在「设置」里改。</div>',
    "");
  setFooter([["好", closeModal]]);
  document.querySelectorAll("#schedRow [data-d]").forEach(b => b.onclick = () => setSchedule(+b.dataset.d, null, b));
  const pick = $("#schedPick");
  if(pick) pick.onclick = () => {
    const v = $("#schedDate").value;
    if(!v){ $("#schedMsg").textContent = "先选个日期。"; return; }
    setSchedule(null, v, pick);
  };
  loadDue();
  if(!cur) renderHome();
}

// ---------- 质量核查 ----------
let badgeTimer = null;

function applyQuality(id, quality){
  if(cur && cur.id === id) cur.quality = quality;
  renderLoop();
  const el = $("#qbadge");
  if(!el) return;
  if(badgeTimer){ clearTimeout(badgeTimer); badgeTimer = null; }
  if(!quality || quality.status === "off"){ el.style.display = "none"; return; }
  el.style.display = "inline-flex";
  el.className = "badge";
  el.onclick = () => showQuality();
  if(quality.status === "pending"){
    el.classList.add("busy");
    el.textContent = "⏳ 核查中";
    pollQuality(id, 0);
  }else if(quality.status === "pass"){
    el.classList.add("ok");
    el.textContent = "✓ 已核查";
  }else if(quality.status === "revise"){
    const n = (quality.issues || []).length;
    el.classList.add("warn");
    el.textContent = "⚠ " + n + " 处疑点" + (quality.revised ? " · 已修订" : "");
  }else{
    el.classList.add("fail");
    el.textContent = "✗ 核查失败";
  }
}

async function pollQuality(id, n){
  if(n > 20){
    const el = $("#qbadge");
    el.className = "badge fail"; el.textContent = "✗ 核查超时";
    return;
  }
  badgeTimer = setTimeout(async () => {
    try{
      const d = await (await fetch("/api/quality/" + encodeURIComponent(id))).json();
      const q = d.quality || {};
      if(q.status === "pending"){ pollQuality(id, n + 1); return; }
      applyQuality(id, q);
      if(cur && cur.id === id) cur.quality = q;
    }catch(e){ pollQuality(id, n + 1); }
  }, 3000);
}

function showQuality(){
  const q = (cur && cur.quality) || {};
  const issues = q.issues || [];
  const sc = q.scores || {};
  let html = "";
  if(sc.accuracy || sc.depth || sc.clarity){
    html += '<div class="ref">准确 ' + (sc.accuracy || "-") + ' · 深度 ' + (sc.depth || "-")
      + ' · 清晰 ' + (sc.clarity || "-") + '（1–5，' + esc(q.criticModel || "") + ' 评）</div>';
  }
  if(!issues.length){
    html += '<div class="placeholder-note" style="margin-top:12px">没有发现事实或逻辑问题。</div>';
  }else{
    html += '<div style="margin-top:14px">' + issues.map(i =>
      '<div class="issue ' + esc(i.level) + '">'
      + '<div class="lvl">第 ' + i.page + ' 页 · ' + esc(i.level) + '</div>'
      + '<div class="q">「' + esc(i.quote) + '」</div>'
      + '<div>' + esc(i.problem) + '</div>'
      + (i.fix ? '<div style="color:#8a8178">改法：' + esc(i.fix) + '</div>' : '')
      + '</div>').join("") + '</div>';
  }
  if(q.revised) html += '<div class="placeholder-note" style="margin-top:10px">已按上述意见修订过一轮，正文以修订后为准。</div>';
  openModal("质量核查", html, '<button class="btn" onclick="document.getElementById(\'modal\').classList.remove(\'on\')">关闭</button>');
}

async function setSchedule(days, isoDate, btn){
  if(!quizState) return;
  const body = days != null ? {id: quizState.id, days: days} : {id: quizState.id, at: isoDate};
  const r = await fetch("/api/schedule", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify(body)});
  const d = await r.json();
  const msg = $("#schedMsg");
  if(d.ok){
    const when = new Date(d.nextReviewAt * 1000).toLocaleString("zh-CN");
    if(msg) msg.textContent = "已改为：" + when + "（" + d.intervalDays + " 天后）";
    loadDue();
    if(cur && quizState && cur.id === quizState.id){
      cur.nextReviewAt = d.nextReviewAt;
      cur.intervalDays = d.intervalDays;
      renderLoop();
    }
  }else if(msg){
    msg.textContent = d.error || "设置失败";
  }
}

// ---------- 设置 ----------
const SET_FIELDS = [
  ["复盘间隔（天）", [
    ["review.firstInterval.wrong", "没想起来", "number"],
    ["review.firstInterval.partial", "有卡顿", "number"],
    ["review.firstInterval.good", "顺畅", "number"],
  ]],
  ["间隔怎么长", [
    ["review.growth.partial", "2 分每次乘", "number"],
    ["review.ease.start", "难度系数初始", "number"],
    ["review.ease.min", "系数下限", "number"],
    ["review.ease.stepPartial", "卡顿扣系数", "number"],
    ["review.ease.stepPenalty", "遗忘扣系数", "number"],
    ["review.maxInterval", "间隔上限（天）", "number"],
  ]],
  ["自动评分", [
    ["grading.enabled", "启用", "bool"],
    ["grading.timeout", "超时（秒）", "number"],
    ["grading.model", "模型", "text"],
  ]],
  ["正文核查", [
    ["quality.mode", "模式（review / off）", "text"],
    ["quality.autoRevise", "发现问题时自动修订", "bool"],
    ["quality.model", "模型", "text"],
  ]],
  ["生成", [
    ["generate.model", "模型", "text"],
    ["generate.timeout", "超时（秒）", "number"],
    ["generate.pages", "页数（auto 或 2-6）", "text"],
  ]],
];

function getPath(obj, path){
  return path.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);
}
function setPath(obj, path, val){
  const ks = path.split(".");
  let o = obj;
  ks.slice(0, -1).forEach(k => { o[k] = o[k] || {}; o = o[k]; });
  o[ks[ks.length - 1]] = val;
}

const PLAN_NAMES = {auto:"自动（按你的表现算）", relaxed:"轻松：3 / 7 / 16 / 35 / 60 天",
  steady:"稳步：1 / 3 / 7 / 15 / 30 / 60 天", dense:"密集：1 / 2 / 4 / 8 / 16 / 32 天",
  custom:"自定义间隔"};

function PLAN_BLOCK(st){
  const p = st.plan || {};
  const opts = Object.keys(PLAN_NAMES).map(k =>
    `<option value="${k}" ${p.mode === k ? "selected" : ""}>${PLAN_NAMES[k]}</option>`).join("");
  const days = [1,2,3,4,5,6,7].map(d =>
    `<label class="wd"><input type="checkbox" data-wd="${d}" ${String(p.remindDays || "").includes(String(d)) ? "checked" : ""}>${"一二三四五六日"[d-1]}</label>`).join("");
  return `<div style="margin-bottom:16px">
    <div class="set-k">学习计划</div>
    <label class="set-row"><span>节奏</span>
      <select data-p="plan.mode" data-t="str">${opts}</select></label>
    <label class="set-row"><span>自定义间隔（天，逗号分隔）</span>
      <input type="text" data-p="plan.custom" data-t="csv" value="${esc((p.custom || []).join(","))}"></label>
    <label class="set-row"><span>到期提醒</span>
      <input type="checkbox" data-p="plan.remindOn" data-t="bool" ${p.remindOn !== false ? "checked" : ""}></label>
    <label class="set-row"><span>每天几点</span>
      <input type="text" data-p="plan.remindAt" data-t="str" value="${esc(p.remindAt || "08:30")}" style="width:90px"></label>
    <div class="set-row"><span>周几提醒</span><div class="wdbox">${days}</div></div>
  </div>`;
}

async function openSettings(){
  const d = await (await fetch("/api/settings")).json();
  const st = d.settings || {};
  let html = PLAN_BLOCK(st);
  SET_FIELDS.forEach(([title, fields]) => {
    html += '<div style="margin-bottom:16px"><div style="font-size:12px;color:#8a8178;margin-bottom:8px">'
      + esc(title) + '</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 14px">';
    fields.forEach(([path, label, type]) => {
      const v = getPath(st, path);
      html += '<label style="display:flex;align-items:center;gap:8px;font-size:13px">'
        + '<span style="flex:1;color:#5f574d">' + esc(label) + '</span>';
      if(type === "bool"){
        html += '<input type="checkbox" data-p="' + path + '" data-t="bool"' + (v ? " checked" : "") + '>';
      }else if(type === "number"){
        html += '<input type="number" step="any" value="' + esc(v) + '" data-p="' + path + '" data-t="num"'
          + ' style="width:80px;padding:4px 8px;border:1px solid var(--line);border-radius:8px">';
      }else{
        html += '<input type="text" value="' + esc(v) + '" data-p="' + path + '" data-t="str"'
          + ' style="width:190px;padding:4px 8px;border:1px solid var(--line);border-radius:8px;font-size:12px">';
      }
      html += '</label>';
    });
    html += '</div></div>';
  });
  html += '<div class="placeholder-note">这些是策略，不是事实：想改就改，改完立刻生效（不用重启）。<br>'
    + '「2 分每次乘 1.2」意味着连着几次卡顿，间隔只会慢慢长；想让复习更密，把系数调小。</div>';
  openModal("设置", html, '<button class="btn primary" id="saveSet">保存</button>'
    + '<button class="btn" id="resetSet">恢复默认</button>');
  $("#saveSet").onclick = async () => {
    const patch = {};
    document.querySelectorAll("[data-p]").forEach(el => {
      const path = el.dataset.p;
      let v;
      if(el.dataset.t === "bool") v = el.checked;
      else if(el.dataset.t === "csv") v = el.value.split(/[,，\s]+/).filter(Boolean).map(Number).filter(n => n > 0);
      else if(el.dataset.t === "num") v = el.value === "" ? null : Number(el.value);
      else v = el.value;
      setPath(patch, path, v);
    });
    const wd = [...document.querySelectorAll("[data-wd]")].filter(x => x.checked).map(x => x.dataset.wd).join(",");
    setPath(patch, "plan.remindDays", wd || "1,2,3,4,5,6,7");
    const r = await fetch("/api/settings", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify(patch)});
    const res = await r.json();
    if(res.ok){
      $("#modalBody").innerHTML = '<div class="ref">已保存。<br>'
        + (res.notes && res.notes.length ? res.notes.map(esc).join("<br>") : "全部生效。") + '</div>';
      $("#modalFoot").innerHTML = '<button class="btn" onclick="document.getElementById(\'modal\').classList.remove(\'on\')">好</button>';
    }else{
      $("#modalBody").innerHTML = '<div class="ref">保存失败：' + esc(res.message || "") + '</div>';
    }
  };
  $("#resetSet").onclick = () => {
    const clean = {};
    Object.keys(d.defaults || {}).forEach(k => { clean[k] = d.defaults[k]; });
    fetch("/api/settings", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify(clean)}).then(() => openSettings());
  };
}

$("#setBtn").onclick = openSettings;
const _statsHook = (e) => { if(e) e.preventDefault(); showStats(); };
if($("#statsBtn")) $("#statsBtn").onclick = _statsHook;
if($("#statsBtn2")) $("#statsBtn2").onclick = _statsHook;
$("#notesBtn").onclick = showNotes;
$("#q_search").addEventListener("input", e => {
  clearTimeout(searchTimer);
  const v = e.target.value.trim();
  searchTimer = setTimeout(() => runSearch(v), 300);
});

async function loadDue(){
  try{
    const d = await (await fetch("/api/due")).json();
    const list = d.due || [];
    if(!list.length){ $("#dueBox").innerHTML = ""; return; }
    $("#dueBox").innerHTML = '<h2>今天要复盘 · ' + list.length + '</h2>'
      + list.map(t => '<div class="item" data-id="' + esc(t.id) + '">'
          + '<span class="t">' + esc(t.title || t.question) + '</span>'
          + '<span class="q">已复盘 ' + t.reviews + ' 次 · 间隔 ' + t.intervalDays + ' 天</span></div>').join("");
    document.querySelectorAll("#dueBox .item").forEach(el => el.onclick = () => startQuiz(el.dataset.id));
  }catch(e){}
}

$("#editBtn").onclick = editStep;
$("#editsBtn").onclick = showEdits;
$("#expandBtn").onclick = async () => {
  if(!cur) return;
  const btn = $("#expandBtn");
  btn.disabled = true; btn.textContent = "补写中…";
  try{
    const r = await fetch("/api/expand", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: cur.id})});
    const d = await r.json();
    if(d.error){ btn.textContent = "失败，再点一次"; btn.disabled = false; return; }
    await open(cur.id);
    $("#warn").textContent = "已补齐 " + d.steps + " 页详解、" + d.quiz + " 道自测题";
  }catch(e){
    btn.textContent = "失败，再点一次";
  }finally{
    btn.disabled = false; btn.textContent = "补详解";
  }
};

$("#polishBtn").onclick = async () => {
  if(!cur || cur.isCourse) return;
  const btn = $("#polishBtn");
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 改写中';
  try{
    const r = await fetch("/api/restyle", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: cur.id})});
    const j = await r.json();
    if(j.ok && j.changed){
      cur.spec = j.spec;
      render();
      btn.textContent = "已改写";
    }else{
      btn.textContent = j.changed === false ? "本来就没有 AI 腔" : "改写失败";
    }
  }catch(e){ btn.textContent = "改写失败"; }
  setTimeout(() => { btn.disabled = false; btn.textContent = "润色"; }, 2600);
};

// ---------------- 疑点 ----------------
const DOUBT_TXT = {open:"未决", investigating:"追查中", resolved:"已解决", accepted:"存疑保留", dropped:"已排除"};

async function loadTopicDoubts(){
  if(!cur || cur.isCourse) return;
  try{
    const d = await (await fetch("/api/topic/" + encodeURIComponent(cur.id))).json();
    cur.doubts = d.doubts || [];
    cur.spec = d.spec || cur.spec;
    render(); renderLoop(); refreshDoubtBadge();
  }catch(e){}
}

async function showDoubts(topicId){
  const url = "/api/doubts" + (topicId ? "?topic=" + encodeURIComponent(topicId) : "");
  const d = await (await fetch(url)).json();
  let list = d.doubts || [];
  if(topicId) list = list.filter(x => x.topicId === topicId);
  const rows = list.length ? list.map(x => `
    <div class="doubt-row" data-tid="${esc(x.topicId)}" data-did="${esc(x.id)}">
      <div class="txt">
        <span class="st-chip st-${x.status}">${DOUBT_TXT[x.status] || x.status}</span>
        ${esc(x.text)}
        <div class="meta">${esc(x.topic)}${x.page ? " · 第 " + x.page + " 页" : ""} · 来自 ${
          ({model:"模型自述",critic:"核查",quiz:"自测",user:"你",organize:"整理"})[x.source] || x.source}
          ${x.verdict ? " · " + ({resolved:"已定",accepted:"存疑",needs_user:"待你定"})[x.verdict] : ""}
          ${x.resolution ? " · " + esc(x.resolution) : ""}</div>
      </div>
      ${x.status === "resolved" || x.status === "dropped" ? "" : `
      <div class="acts">
        <button class="btn" data-act="resolve">解决</button>
        <button class="btn" data-act="accepted">存疑</button>
        <button class="btn" data-act="dropped">排除</button>
      </div>`}
    </div>`).join("") : '<div class="q" style="padding:14px 4px">没有未决疑点。</div>';

  const openN = list.filter(x => ["open","investigating"].includes(x.status)).length;
  openModal("疑点 · " + openN + " 条未决",
    rows + (topicId ? `<input class="doubt-in" id="newDoubt" placeholder="这段话哪里没讲清？写一句，我来记着">` : ""),
    `<button class="btn" id="autoDoubt" ${openN ? "" : "disabled"}>自动查${openN ? " " + Math.min(openN, 3) + " 条" : ""}</button>`
    + (topicId ? '<button class="btn primary" id="addDoubt">记下这条疑点</button>' : ""));

  document.querySelectorAll(".doubt-row").forEach(row => {
    row.querySelectorAll("[data-act]").forEach(btn => {
      btn.onclick = async () => {
        const act = btn.dataset.act;
        let res = "";
        if(act === "resolve"){
          res = prompt("结论是什么？（写一句，会记进笔记）") || "";
          if(!res.trim()){ alert("解决必须写结论，否则还是没解决。"); return; }
        }
        const r = await fetch("/api/doubt/update", {method:"POST", headers:{"Content-Type":"application/json"},
          body: JSON.stringify({topicId: row.dataset.tid, doubtId: row.dataset.did, status: act, resolution: res})});
        const j = await r.json();
        if(j.ok){ showDoubts(topicId); if(cur) refreshDoubtBadge(); }
        else alert(j.error || "操作失败");
      };
    });
  });
  const auto = $("#autoDoubt");
  if(auto) auto.onclick = async () => {
    auto.disabled = true;
    auto.innerHTML = '<span class="spin"></span> 核查中';
    const body = {limit: 3};
    if(topicId) body.topicId = topicId;
    try{
      const r = await fetch("/api/doubt/auto", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify(body)});
      const j = await r.json();
      if(!j.ok){ alert(j.message || "核查失败"); auto.disabled = false; auto.textContent = "重试"; return; }
      showDoubts(topicId);
      if(cur) { refreshDoubtBadge(); loadTopicDoubts(); }
      const msg = j.checked === 0 ? "没有需要查的疑点。"
        : `查了 ${j.checked} 条：定下 ${j.resolved} 条，存疑 ${j.accepted} 条，改了 ${j.fixed} 页。`;
      setTimeout(() => alert(msg), 120);
    }catch(e){
      alert("网络错误，再试一次"); auto.disabled = false; auto.textContent = "重试";
    }
  };

  if($("#addDoubt")) $("#addDoubt").onclick = async () => {
    const text = $("#newDoubt").value.trim();
    if(!text) return;
    await fetch("/api/doubt", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({topicId, text, source:"user", page: (allMode ? null : step + 1)})});
    showDoubts(topicId);
    if(cur && cur.id === topicId) refreshDoubtBadge();
  };
}

function refreshDoubtBadge(){
  const n = ((cur && cur.doubts) || []).filter(d => d.status === "open" || d.status === "investigating").length;
  const b = $("#doubtN");
  if(b){ b.textContent = n; b.style.display = n ? "inline-flex" : "none"; }
}

$("#doubtBtn").onclick = () => cur && !cur.isCourse ? showDoubts(cur.id) : showDoubts();

$("#noteBtn").onclick = showNote;
$("#metaBtn").onclick = editMeta;
$("#quizBtn").onclick = () => startQuiz();

function itemHTML(t){
  const tags = (t.tags || []).slice(0, 3).map(x => `<span class="tagchip">${esc(x)}</span>`).join("");
  const flag = t.quality === "revise" ? " · 已修订" : (t.quality === "pass" ? " · 已核验" : "");
  const st = t.due ? '<span class="st due" title="到期待复习"></span>'
    : (t.reviews ? '<span class="st ok" title="已测过"></span>' : '<span class="st untested" title="还没自测"></span>');
  return `<div class="item ${cur&&cur.id===t.id?'active':''}" data-id="${esc(t.id)}">${st}
     <span class="del" data-del="${esc(t.id)}" title="删除（移入回收站）">×</span>
     <span class="t">${esc(t.title||t.question)}</span>
     <span class="q">${t.steps} 页<span class="qflag">${flag}</span>${tags ? " · " + tags : ""}</span>
   </div>`;
}

// 讲解区滚动：检测还有没有内容，键盘也能翻
function bindExplainScroll(){
  const ex = document.querySelector(".explain");
  if(!ex || ex.__bound) return;
  ex.__bound = true;
  const upd = () => {
    const more = ex.scrollHeight - ex.clientHeight - ex.scrollTop > 8;
    ex.classList.toggle("more", more);
  };
  ex.addEventListener("scroll", upd, {passive: true});
  new MutationObserver(upd).observe(ex, {childList: true, subtree: true});
  setTimeout(upd, 300);
}
setTimeout(bindExplainScroll, 400);
setTimeout(bindExplainScroll, 1500);

let turnFocus = null;

// 显式意图：只有带冒号的前缀才算声明。「重新画一张图，字号调大」仍是追问。
const INTENT_NEW = /^(?:重新画|重画|新话题|换个话题|另起一篇|换一篇)\s*[：:]\s*/;
const INTENT_FOLLOW = /^(?:追问|接着问|顺着问|继续说)\s*[：:]\s*/;

function splitIntent(text){
  if(INTENT_NEW.test(text)) return {q: text.replace(INTENT_NEW, "").trim(), mode: "new"};
  if(INTENT_FOLLOW.test(text)) return {q: text.replace(INTENT_FOLLOW, "").trim(), mode: "follow"};
  return {q: text, mode: ""};
}

// 「重新画」按钮只在已经有一篇的时候出现：它是退出当前话题的出口
function syncDrawButtons(){
  const nb = $("#newdraw");
  if(!nb) return;
  nb.style.display = cur ? "" : "none";
  nb.disabled = !cur || busy;
}

async function followUp(q, mode){
  busy = true;
  const btn = $("#go");
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 追问中…';
  $("#warn").textContent = "把这一问接到图上，通常 10–25 秒。";
  try{
    const body = {question: q, topicId: cur.id};
    if(mode) body.mode = mode;
    const r = await fetch("/api/ask", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify(body)});
    const d = await r.json();
    if(d.kind === "patch"){
      cur.spec = d.spec; cur.turns = d.turns || []; cur.quality = d.quality || cur.quality;
      $("#q").value = "";
      const firstNew = (d.info && d.info.addedSteps && d.info.addedSteps.length) ? d.info.addedSteps[0] : null;
      step = firstNew != null ? firstNew : Math.max(0, (cur.spec.steps || []).length - 1);
      allMode = false; turnFocus = d.turnId;
      render(); renderTurns(); applyQuality(cur.id, cur.quality);
      $("#warn").textContent = (d.note || "已在图上补充") +
        (d.info && d.info.warnings && d.info.warnings.length ? "｜" + d.info.warnings.join("；") : "");
      loadList();
    }else if(d.kind === "chat"){
      $("#q").value = "";
      openModal("追问的回答", '<div class="md">' + renderDetailMd(d.answer || "") + '</div>', "");
      renderTurns();
      $("#warn").textContent = "这一次没有动图，只做了文字回答。";
    }else if(d.kind === "out_of_scope" || d.kind === "too_big"){
      const label = d.kind === "out_of_scope" ? "超出这张图的范围" : "改动太大";
      openModal(label,
        '<div class="ref">' + esc(d.message || "") + '</div>'
        + '<div class="placeholder-note" style="margin-top:10px">两个选择：当成新话题另画一篇（不碰这篇），' +
          '还是留在这篇里只做文字回答。</div>',
        '<button class="btn primary" id="newTopic">重新画一篇</button>'
        + '<button class="btn" id="stayHere">留在这篇追问</button>');
      $("#newTopic").onclick = () => {
        $("#modal").classList.remove("on");
        $("#q").value = q; ask("new");
      };
      $("#stayHere").onclick = () => {
        $("#modal").classList.remove("on");
        $("#q").value = q; ask("follow");
      };
    }else{
      $("#warn").textContent = d.message || "追问失败，再试一次";
    }
  }catch(e){
    $("#warn").textContent = "连不上本地服务。";
  }finally{
    busy = false; btn.disabled = false;
    btn.textContent = cur ? "继续追问" : "画给我看";
  }
}

function renderTurns(){
  const box = $("#turns");
  if(!box) return;
  const turns = (cur && cur.turns) || [];
  if(!turns.length){ box.innerHTML = ""; return; }

  const LIMIT = 3;
  const showAll = window.__turnsAll === true;
  const list = showAll ? turns : turns.slice(0, LIMIT);

  box.innerHTML = `<div class="t-h"><span>追问记录</span><span class="n">${turns.length} 条 · 点一条只看它的改动</span></div>`
    + '<div class="tlist">'
    + list.map((t, i) => {
        const pages = (t.addedSteps || []).length;
        const when = t.at ? new Date((t.at || 0) * 1000).toLocaleDateString("zh-CN", {month:"numeric", day:"numeric"}) : "";
        return `<div class="turn ${turnFocus === t.id ? "on" : ""}" data-turn="${esc(t.id)}" title="${esc(t.q || "")}">
          <span class="b">${i + 1}</span>
          <span class="body">
            <span class="q1">${esc(t.q || "（首问）")}</span>
            <span class="meta">${pages ? "<b>+" + pages + " 页</b>" : "<b>初始讲解</b>"}${when ? " · " + when : ""}</span>
          </span>
        </div>`;
      }).join("")
    + "</div>"
    + (turns.length > LIMIT
        ? `<div class="tmore" id="turnsMore">${showAll ? "收起" : "还有 " + (turns.length - LIMIT) + " 条 · 展开"}</div>`
        : "");

  document.querySelectorAll("#turns .turn").forEach(el => el.onclick = () => {
    turnFocus = (turnFocus === el.dataset.turn) ? null : el.dataset.turn;
    if(turnFocus){
      const t = (cur.turns || []).find(x => x.id === turnFocus);
      if(t && t.addedSteps && t.addedSteps.length){ step = t.addedSteps[0]; allMode = false; }
    }
    render(); renderTurns();
  });
  const more = $("#turnsMore");
  if(more) more.onclick = () => { window.__turnsAll = !showAll; renderTurns(); };
}

const PAGE_SIZE = 20;
let listCache = [], listPage = 0, listMode = "topics", listQuery = "";

async function loadList(){
  listMode = "topics"; listQuery = ""; listPage = 0;
  const d = await apiGet("/api/topics");
  listCache = d.topics || [];
  renderPage();
  loadDue();
}

function renderPage(){
  const total = listCache.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if(listPage > pages - 1) listPage = pages - 1;
  const slice = listCache.slice(listPage * PAGE_SIZE, (listPage + 1) * PAGE_SIZE);
  const items = $("#items");

  items.innerHTML = slice.length
    ? slice.map(t => t.__search ? searchItemHTML(t) : itemHTML(t)).join("")
    : `<div class="q" style="padding:6px 4px">${listMode === "search" ? "没找到匹配内容" : "还没有。先问一句。"}</div>`;

  // 分页条
  let pager = $("#pager");
  if(!pager){
    pager = document.createElement("div");
    pager.id = "pager"; pager.className = "pager";
    items.parentNode.appendChild(pager);
  }
  if(pages > 1){
    pager.style.display = "flex";
    pager.innerHTML = `<button class="btn" id="pgPrev" ${listPage === 0 ? "disabled" : ""}>上一页</button>
      <span class="sp">${listPage + 1} / ${pages} · 共 ${total} 条</span>
      <button class="btn" id="pgNext" ${listPage >= pages - 1 ? "disabled" : ""}>下一页</button>`;
    $("#pgPrev").onclick = () => { listPage--; renderPage(); };
    $("#pgNext").onclick = () => { listPage++; renderPage(); };
  }else{
    pager.style.display = "none";
  }

  items.querySelectorAll(".item").forEach(el => {
    el.querySelectorAll(".pg").forEach(a => {
      a.onclick = async (ev) => {
        ev.stopPropagation();
        await open(el.dataset.id);
        step = (+a.dataset.pg) - 1; allMode = false; render();
      };
    });
    const del = el.querySelector(".del");
    if(del){
      del.onclick = (e) => {
        e.stopPropagation();
        deleteTopic(del.dataset.del, (el.querySelector(".t") || {}).textContent || "");
      };
    }
    el.onclick = async (e) => {
      if(e.target.classList.contains("del")) return;
      await open(el.dataset.id);
      const pg = +el.dataset.page;
      if(pg){ step = pg - 1; allMode = false; render(); }
    };
  });
}

function searchItemHTML(r){
  const pages = (r.__pages || []).slice(0, 6).map(n => `<a class="pg" data-pg="${n}">第 ${n} 页</a>`).join(" ");
  const more = (r.__pages || []).length > 6 ? ` 等 ${r.__pages.length} 页` : "";
  return `<div class="item" data-id="${esc(r.id)}" data-page="${(r.__pages || [])[0] || ""}">
     <span class="t">${r.__title || esc(r.title)}</span>
     <span class="q">${pages}${more}${r.__snippet ? " · " + r.__snippet : ""}</span>
   </div>`;
}

// ---------- 搜索 ----------
let searchTimer = null;
async function runSearch(q){
  if(!q){ $("#listTitle").textContent = "学过的"; return loadList(); }
  const d = await apiGet("/api/search?q=" + encodeURIComponent(q));
  const rs = d.results || [];
  const hl = (txt) => esc(txt).replace(
    new RegExp(esc(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), m => "<mark>" + m + "</mark>");

  // 按篇聚合：一篇里命中多页只显示一条
  const map = new Map();
  rs.forEach(r => {
    const g = map.get(r.id) || {id: r.id, title: r.title, pages: [], snippet: r.snippet || ""};
    if(r.page && !g.pages.includes(r.page)) g.pages.push(r.page);
    if(!g.snippet && r.snippet) g.snippet = r.snippet;
    map.set(r.id, g);
  });
  const groups = [...map.values()].map(g => ({...g, pages: g.pages.sort((a, b) => a - b)}));

  listMode = "search"; listQuery = q; listPage = 0;
  listCache = groups.map((g, i) => ({...g, __search: true,
    __title: hl(g.title),
    __snippet: hl((g.snippet || "").slice(0, 100)),
    __pages: g.pages}));
  $("#listTitle").textContent = "搜索：" + q + "（" + groups.length + " 篇 / " + rs.length + " 处）";
  renderPage();
}

// ---------- 概念跳转 ----------
async function showTerm(label){
  const d = await (await fetch("/api/term/" + encodeURIComponent(label))).json();
  const list = (d.topics || []).map(t =>
    `<div class="item" data-id="${esc(t.id)}" data-page="${t.page}" style="border:1px solid var(--line);margin-bottom:6px">
       <span class="t">${esc(t.title)}</span>
       <span class="q">第 ${t.page} 页 · ${esc(t.plain || "")}</span>
     </div>`).join("");
  openModal("概念：" + label,
    (list ? `<div class="placeholder-note" style="margin-bottom:10px">这个概念出现在 ${d.topics.length} 篇里</div>` + list
           : '<div class="placeholder-note">只在这篇里出现过。</div>'),
    "");
  document.querySelectorAll("#modalBody .item").forEach(el =>
    el.onclick = async () => {
      $("#modal").classList.remove("on");
      await open(el.dataset.id);
      const p = +el.dataset.page; if(p){ step = p - 1; allMode = false; render(); }
    });
}

// ---------- 看板 ----------
async function showNotes(){
  const d = await (await fetch("/api/notes/list")).json();
  const files = d.files || [];
  openModal("笔记",
    '<div class="placeholder-note" style="margin-bottom:10px">'
    + '笔记就存在这里，标准 Markdown，可以直接用 Obsidian / VS Code 打开：<br>'
    + '<code style="font-size:12px">' + esc(d.dir || "") + '</code></div>'
    + (files.length
        ? '<div style="font-size:13px;line-height:1.9">' + files.slice(0, 40).map(f => "· " + esc(f)).join("<br>") + '</div>'
        : '<div class="placeholder-note">还没有导出过。点下面的「导出全部」。</div>')
    + '<div class="placeholder-note" style="margin-top:10px">'
    + '每篇含：frontmatter（标签/质检/下次复习）· 大纲 · 正文 · 术语双链 · 关系 · 追问记录 · 自测 · 作答历史 · 我的理解 · 修订记录。</div>',
    '<button class="btn primary" id="exportNotes">导出全部</button>'
    + '<a class="btn" href="/api/notes/index" target="_blank">索引 INDEX.md</a>');
  $("#exportNotes").onclick = async () => {
    const b = $("#exportNotes");
    b.disabled = true; b.textContent = "导出中…";
    const r = await fetch("/api/notes/export", {method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"});
    const res = await r.json();
    b.disabled = false; b.textContent = res.ok ? ("已导出 " + res.exported + " 篇") : "导出失败";
    if(res.ok) setTimeout(showNotes, 700);
  };
}

function chartBlock(d){
  const up = d.upcoming || [];
  const max = Math.max(1, ...up.map(u => u.n));
  let html = '<div style="margin-top:16px;border-top:1px dashed var(--line);padding-top:12px">'
    + '<div style="font-size:12px;color:#8a8178;margin-bottom:2px">未来 7 天要复习</div>';
  if(up.length){
    html += '<div class="chart">' + up.map(u =>
      `<div class="bar ${u.today?'today':''}" style="height:${Math.max(3, u.n / max * 56)}px">`
      + (u.n ? `<span>${u.n}</span>` : "") + '</div>').join("") + '</div>'
      + '<div class="chart-x">' + up.map(u => `<div>${u.today ? "今天" : u.date.slice(3)}</div>`).join("") + '</div>';
  }
  if(d.streak) html += '<div class="streak">连续学习 ' + d.streak + ' 天</div>';
  html += '</div>';
  return html;
}

async function sweepBlock(){
  const d = await (await fetch("/api/sweep")).json();
  const last = (d.history || [])[(d.history || []).length - 1];
  const when = last ? new Date(last.at * 1000).toLocaleString("zh-CN") : "还没跑过";
  let html = '<div style="margin-top:16px;border-top:1px dashed var(--line);padding-top:12px">'
    + '<div style="font-size:12px;color:#8a8178;margin-bottom:6px">每日复检</div>'
    + '<div style="font-size:13px;line-height:1.9">上次：' + esc(when)
    + (last ? '　查 ' + last.checked + ' 篇 · 修订 ' + last.fixed + ' 篇 · 问题 ' + last.issues + ' 处' : "")
    + '<br>待查：' + (d.candidates || []).length + ' 篇（每天 03:00 自动跑，上限 10 篇）</div>';
  if(last && (last.items || []).length){
    html += '<div style="font-size:12px;color:#5f574d;margin-top:6px">'
      + last.items.map(it => "· " + esc(it.title || it.id) + "：" + esc(it.status || "") +
          (it.revised ? "（已修订）" : "")).slice(0, 6).join("<br>") + '</div>';
  }
  html += '<div style="margin-top:8px"><button class="btn" id="runSweep">立即复检</button>'
    + '<button class="btn" id="backfillTags" style="margin-left:8px">给旧话题打标签</button></div></div>';
  setTimeout(() => {
    const rb = document.getElementById("runSweep");
    if(rb) rb.onclick = async () => {
      rb.disabled = true; rb.textContent = "复检中…（每篇 10–30 秒）";
      const r = await fetch("/api/sweep", {method:"POST", headers:{"Content-Type":"application/json"}, body:'{"limit":3}'});
      const res = await r.json();
      rb.disabled = false; rb.textContent = "立即复检";
      openModal("复检完成",
        '<div class="ref">查 ' + (res.checked||0) + ' 篇 · 修订 ' + (res.fixed||0) + ' 篇 · 问题 ' + (res.issues||0) + ' 处</div>'
        + '<div style="margin-top:10px;font-size:13px">' + (res.items||[]).map(i =>
            "· " + esc(i.title||i.id) + "：" + esc(i.status||"") + (i.revised ? "（已修订）" : "")).join("<br>") + '</div>', "");
    };
    const tb = document.getElementById("backfillTags");
    if(tb) tb.onclick = async () => {
      tb.disabled = true; tb.textContent = "打标签中…";
      const r = await fetch("/api/backfill-tags", {method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"});
      const res = await r.json();
      tb.disabled = false; tb.textContent = "给旧话题打标签";
      tb.textContent = res.ok ? ("已补 " + (res.updated||0) + " 篇") : "失败";
      if(res.ok) loadList();
    };
  }, 0);
  return html;
}

async function showWeekReport(){
  openModal("本周周报", '<div class="q">正在汇总…</div>', "");
  const r = await fetch("/api/report");
  const j = await r.json();
  openModal("本周周报",
    '<pre class="md" id="reportMd" style="white-space:pre-wrap;font:13px/1.75 ui-monospace,monospace">'
    + esc(j.markdown || "生成失败") + "</pre>",
    '<button class="btn" id="copyReport">复制</button>');
  const c = $("#copyReport");
  if(c) c.onclick = () => {
    const t = $("#reportMd").textContent;
    navigator.clipboard.writeText(t); c.textContent = "已复制";
    setTimeout(() => c.textContent = "复制", 1600);
  };
}

async function showStats(){
  const d = await (await fetch("/api/stats")).json();
  const row = (k, v) => `<tr><td style="padding:6px 10px;border-bottom:1px solid var(--line)">${k}</td>
     <td style="padding:6px 10px;border-bottom:1px solid var(--line);text-align:right"><b>${v}</b></td></tr>`;
  openModal("学习看板",
    `<table style="width:100%;border-collapse:collapse;font-size:13.5px">`
    + row("话题数", d.topics) + row("总页数", d.pages) + row("今天要复盘", d.due)
    + row("累计答题", d.reviews) + row("有正文", d.withDetail)
    + row("质检通过 / 有疑点 / 未查", `${d.quality.pass} / ${d.quality.revise} / ${d.quality.none}`)
    + `</table>`
    + `<div style="margin-top:14px;display:flex;gap:8px"><button class="btn" id="weekReport">生成本周周报</button>`
    + `<button class="btn" id="openTrash">回收站</button>`
    + `<button class="btn" id="openBackup">备份</button></div>`
    + chartBlock(d)
    + await sweepBlock()
    + (d.tags && d.tags.length
        ? '<div style="margin-top:12px">' + d.tags.map(([t, n]) =>
            `<span class="tagchip" style="cursor:pointer" data-tag="${esc(t)}">${esc(t)} ${n}</span>`).join("") + '</div>'
        : '<div class="placeholder-note" style="margin-top:12px">还没有标签。新生成的话题会自动打标签。</div>'),
    "");
  const _wr = $("#weekReport"); if(_wr) _wr.onclick = showWeekReport;
  const _tr = $("#openTrash"); if(_tr) _tr.onclick = showTrash;
  const _bk = $("#openBackup"); if(_bk) _bk.onclick = showBackups;
  document.querySelectorAll("#modalBody [data-tag]").forEach(el =>
    el.onclick = () => { $("#q_search").value = el.dataset.tag; runSearch(el.dataset.tag); $("#modal").classList.remove("on"); });
}

// ---------------- 体系学习 ----------------
let courseCur = null;

const MASTERY_TXT = {none:"未学", new:"学过未测", weak:"薄弱", learning:"巩固中", mastered:"已掌握"};

async function showCourses(){
  const r = await fetch("/api/courses");
  const d = await r.json();
  const list = (d.courses || []).map(c => {
    const pct = c.total ? Math.round(c.learned / c.total * 100) : 0;
    return `<div class="item" data-cid="${esc(c.id)}" style="cursor:pointer">
      <span class="t">${esc(c.title)}</span>
      <span class="q">${esc(c.summary || "")}</span>
      <div style="height:4px;background:#eae5dc;border-radius:2px;margin-top:6px">
        <div style="width:${pct}%;height:4px;background:var(--accent);border-radius:2px"></div>
      </div>
      <span class="q">已学 ${c.learned} / ${c.total}</span>
    </div>`;
  }).join("") || '<div class="q" style="padding:8px 4px">还没有体系。下面填一个领域建一张地图。</div>';

  openModal("体系",
    list + `<div style="margin-top:16px;border-top:1px dashed var(--line);padding-top:12px">
      <div class="q" style="margin-bottom:6px">新建体系</div>
      <input id="cTitle" placeholder="领域，例如 TCP/IP、免疫系统、微积分入门"
        style="width:100%;padding:8px;border:1px solid var(--line);border-radius:8px;font:14px inherit;margin-bottom:6px"/>
      <input id="cGoal" placeholder="想达到什么（可不填），例如：能解释一次网页请求的全过程"
        style="width:100%;padding:8px;border:1px solid var(--line);border-radius:8px;font:14px inherit"/>
      <div class="q" id="cHint" style="margin-top:6px">生成 8–16 个概念与依赖关系，通常 20–40 秒。</div>
    </div>`,
    '<button class="btn" id="cGo">生成体系</button>');

  document.querySelectorAll("#modalBody .item[data-cid]").forEach(el => {
    el.onclick = () => { closeModal(); openCourse(el.dataset.cid); };
  });
  $("#cGo").onclick = async () => {
    const title = $("#cTitle").value.trim();
    if(!title) return;
    const btn = $("#cGo"); btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 设计中…';
    $("#cHint").textContent = "模型正在拆骨架，20–40 秒。";
    try{
      const res = await fetch("/api/course", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({title, goal: $("#cGoal").value.trim()})});
      const j = await res.json();
      if(!j.ok){ $("#cHint").textContent = j.message || "生成失败"; btn.disabled = false; btn.textContent = "重试"; return; }
      closeModal(); openCourse(j.course.id);
    }catch(e){ $("#cHint").textContent = "网络错误，再试一次"; btn.disabled = false; btn.textContent = "重试"; }
  };
}

async function openCourse(cid){
  const r = await fetch("/api/course/" + encodeURIComponent(cid));
  if(!r.ok) return;
  const {course} = await r.json();
  courseCur = course;
  const nodes = course.nodes.map(n => ({
    id: n.id, label: n.label, plain: n.plain, rank: n.rank,
    tone: n.mastery === "none" ? "none" : n.mastery === "new" ? "fresh" : n.mastery
  }));
  cur = {
    id: "course:" + course.id, isCourse: true,
    spec: {title: course.title, summary: course.summary || course.goal || "",
           nodes, edges: course.edges || [],
           steps: [{caption: "体系图", focus: nodes.map(n => n.id), detail: "", points: []}]}
  };
  step = 0; allMode = true; turnFocus = null;
  document.body.classList.add("course");
  document.body.classList.remove("home");
  $("#title").textContent = course.title;
  $("#summary").textContent = (course.summary || "") + "（学 " + course.learned + " / " + course.total + "）";
  $("#q").placeholder = "想问体系里某个概念？点图上的框，或直接在这里问。";
  $("#go").textContent = "画给我看";
  render();
  renderCoursePanel();
  $("#prev").style.display = "none"; $("#next").style.display = "none";
  $("#dots").innerHTML = "";
}

function renderCoursePanel(){
  if(!courseCur) return;
  const c = courseCur;
  const pct = c.total ? Math.round(c.learned / c.total * 100) : 0;
  const cnt = {};
  c.nodes.forEach(n => cnt[n.mastery] = (cnt[n.mastery] || 0) + 1);
  const legend = ["mastered","learning","weak","new","none"].filter(k => cnt[k])
    .map(k => `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:10px">
      <i style="width:8px;height:8px;border-radius:2px;background:${TONE[k === "new" ? "fresh" : k].stroke}"></i>
      ${MASTERY_TXT[k]} ${cnt[k]}</span>`).join("");

  $("#excap").textContent = "体系进度";
  $("#exbody").innerHTML =
    `<div style="height:6px;background:#eae5dc;border-radius:3px;margin-bottom:8px">
       <div style="width:${pct}%;height:6px;background:var(--accent);border-radius:3px"></div></div>
     <div style="font-size:13px;margin-bottom:10px">已学 <b>${c.learned}</b> / ${c.total}　${legend}</div>`
    + (c.next
        ? `<div style="font-size:13px;margin-bottom:8px">建议下一步：<b>${esc(c.next.label)}</b>
             <button class="btn" id="learnNext" style="margin-left:6px;height:24px;padding:0 8px;font-size:11px">开始学</button></div>`
        : `<div style="font-size:13px;color:var(--accent);margin-bottom:8px">这张图上的概念都学过了。</div>`)
    + `<div class="q" style="font-size:12px">点任意概念：已学过的打开那篇，没学过的开始学。</div>`;
  if($("#learnNext")) $("#learnNext").onclick = () => courseNodeClick(c.next);
  $("#expoints").innerHTML = "";
}

async function courseNodeClick(n){
  if(!courseCur) return;
  const node = courseCur.nodes.find(x => x.id === n.id) || n;
  if(node.topicId){
    const r = await fetch("/api/topic/" + encodeURIComponent(node.topicId));
    if(r.ok){
      $("#prev").style.display = ""; $("#next").style.display = "";
      courseCur = null;
      await open(node.topicId);
      return;
    }
  }
  $("#exbody").innerHTML = '<span class="placeholder-note">正在为「' + esc(node.label) + '」生成讲解，约 30–60 秒…</span>';
  try{
    const res = await fetch("/api/course/learn", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({courseId: courseCur.id, nodeId: node.id})});
    const j = await res.json();
    if(!j.ok){ $("#exbody").innerHTML = '<span class="placeholder-note">生成失败：' + esc(j.message || "") + '</span>'; return; }
    $("#prev").style.display = ""; $("#next").style.display = "";
    courseCur = null;
    await open(j.topicId);
  }catch(e){
    $("#exbody").innerHTML = '<span class="placeholder-note">网络错误，再试一次。</span>';
  }
}

$("#courseBtn").onclick = showCourses;

// ---------------- 闭环导航 / 首页 / 忙态 ----------------
const LOOP_STEPS = ["学", "验", "测", "记", "复"];

function fmtNext(ts){
  if(!ts) return "未排";
  const d = Math.ceil((ts - Date.now() / 1000) / 86400);
  if(d <= 0) return "今天该复习";
  if(d === 1) return "明天复习";
  return d + " 天后复习";
}

function renderLoop(){
  const bar = $("#loopbar");
  if(!bar) return;
  if(!cur || cur.isCourse){ bar.innerHTML = ""; bar.style.display = "none"; return; }
  bar.style.display = "flex";

  const spec = cur.spec || {};
  const steps = spec.steps || [];
  const withDetail = steps.filter(s => s.detail).length;
  const q = cur.quality || {};
  const quiz = (spec.quiz || []).length;
  const answered = (cur.reviews || []).length;
  const hasNote = !!cur.myNote;

  const qMap = {pass:["已核验","done"], revise:["已修订","done"], pending:["核查中",""],
                failed:["核查失败","todo"], none:["未核查",""]};
  const qs = qMap[q.status || "none"] || qMap.none;

  const chips = [
    {k:"学", text: "读 " + withDetail + "/" + steps.length, cls: withDetail === steps.length && steps.length ? "done" : "",
     act: () => { const eb = $("#expandBtn"); if(eb && eb.style.display !== "none") eb.click(); else $("#canvas").scrollIntoView({behavior:"smooth", block:"center"}); }},
    {k:"验", text: qs[0], cls: qs[1], act: showQuality},
    {k:"测", text: quiz ? ("已答 " + Math.min(answered, quiz) + "/" + quiz) : "无题",
     cls: quiz && answered >= quiz ? "done" : (quiz ? "todo" : ""), act: () => startQuiz()},
    {k:"记", text: hasNote ? "有我的理解" : "还没写", cls: hasNote ? "done" : "todo", act: showNote},
    {k:"复", text: fmtNext(cur.nextReviewAt), cls: (cur.nextReviewAt || 0) <= Date.now() / 1000 ? "todo" : "done",
     act: openReschedule}
  ];

  bar.innerHTML = chips.map((c, i) =>
    `<span class="chip ${c.cls}" data-i="${i}"><i></i><span class="n">${c.k}</span>${esc(c.text)}</span>`).join("");
  bar.querySelectorAll(".chip").forEach(el => {
    el.onclick = () => chips[+el.dataset.i].act();
  });
}

function openReschedule(){
  if(!cur) return;
  openModal("复习安排",
    `<div class="ref">现在：${esc(fmtNext(cur.nextReviewAt))}</div>
     <div class="q" style="margin-top:10px">自测之后系统会按表现自动排。想手动指定就点下面：</div>`,
    `<button class="btn" data-d="1">明天</button>
     <button class="btn" data-d="3">3 天后</button>
     <button class="btn" data-d="7">一周后</button>`);
  document.querySelectorAll("#modalFoot [data-d]").forEach(b => {
    b.onclick = () => setSchedule(+b.dataset.d, null, b);
  });
}

async function renderHome(){
  if(cur) return;
  const box = $("#canvas");
  document.body.classList.add("home");
  $("#title").textContent = "今天从哪里开始";
  $("#summary").textContent = "有到期的就先复习，没有就在左侧提一个新问题。";
  box.innerHTML = '<div class="empty">正在看看今天有什么…</div>';
  let due = [], courses = [], stats = {};
  try{
    const [d1, d2, d3] = await Promise.all([
      fetch("/api/due").then(r => r.json()).catch(() => ({})),
      fetch("/api/courses").then(r => r.json()).catch(() => ({})),
      fetch("/api/stats").then(r => r.json()).catch(() => ({}))
    ]);
    due = d1.due || []; courses = d2.courses || []; stats = d3 || {};
  }catch(e){}

  const need = courses.filter(c => c.learned < c.total).slice(0, 1);
  const dueRows = due.slice(0, 3).map(t =>
    `<div class="row" data-id="${esc(t.id)}">· ${esc(t.title || t.question)}</div>`).join("");

  const focus = stats.focus;
  const focusHTML = focus ? `<div class="focuscard">
      <div class="fl"><div class="k">今天练这个</div>
        <div class="v">《${esc(focus.title || "")}》</div>
        <div class="why">${esc(focus.why || "")}</div></div>
      <button class="btn" id="startFocus">开始</button>
    </div>` : "";

  box.innerHTML = focusHTML + (due.length ? `<div class="duebar">
      <b>${due.length}</b> 篇今天该复习
      <span style="opacity:.8">${esc(due.slice(0,2).map(x => "《" + (x.title||x.question) + "》").join(" "))}</span>
      <button class="go" id="startDue">开始复习</button>
    </div>` : "") + `<div class="home">
    <h3>今日概览</h3>
    <div class="cards">
      <div class="card">
        <div class="k">今天要复习</div>
        <div class="v">${due.length} <em>篇</em></div>
        ${dueRows || '<div class="q">没有到期的。</div>'}
      </div>
      <div class="card">
        <div class="k">体系进度</div>
        <div class="v">${courses.length ? courses[0].learned + " <em>/ " + courses[0].total + " 个概念</em>" : "未建"}</div>
        ${need.length
          ? `<div class="row" data-cid="${esc(need[0].id)}">继续《${esc(need[0].title)}》</div>`
          : `<div class="q">${courses.length ? "这门课学完了。" : "建一张概念地图，知道先学什么。"}</div>`}
      </div>
      <div class="card">
        <div class="k">未决疑点</div>
        <div class="v">${(stats.doubts && stats.doubts.open) || 0} <em>条</em></div>
        <div class="row" id="openDoubts">${(stats.doubts && stats.doubts.open) ? "去处理" : "没有悬着的问题"}</div>
      </div>
      <div class="card">
        <div class="k">累计</div>
        <div class="v">${stats.topics || 0} <em>篇笔记</em></div>
        <div class="q">连续 ${stats.streak || 0} 天 · 答题 ${stats.reviews || 0} 次</div>
      </div>
    </div>
    <div class="loopnote">
      <b>一次完整的学习是五步</b>
      <span>学</span>读讲解 <i>→</i> <span>验</span>核事实 <i>→</i> <span>测</span>先答后看
      <i>→</i> <span>记</span>写下自己的话 <i>→</i> <span>复</span>按期再问一遍
      <div class="q" style="margin-top:6px;font-size:12px">打开任意一篇后，顶部会出现这五步的当前状态，点一下就能跳到对应动作。</div>
    </div>
  </div>`;

  box.querySelectorAll(".row[data-id]").forEach(el => el.onclick = () => open(el.dataset.id));
  box.querySelectorAll(".row[data-cid]").forEach(el => el.onclick = () => openCourse(el.dataset.cid));
  const od = box.querySelector("#openDoubts"); if(od) od.onclick = () => showDoubts();
  const sd = box.querySelector("#startDue"); if(sd) sd.onclick = () => open(due[0].id);
  const sf = box.querySelector("#startFocus"); if(sf) sf.onclick = () => open(focus.id);
}

// 全局忙态：任何把 #go 禁掉的流程都会点亮顶部细线
new MutationObserver(() => {
  document.body.classList.toggle("loading", !!($("#go") && $("#go").disabled));
}).observe($("#go"), {attributes: true, attributeFilter: ["disabled"]});

$("#courseBack").onclick = () => {
  document.body.classList.remove("course");
  courseCur = null; cur = null;
  $("#prev").style.display = ""; $("#next").style.display = "";
  $("#title").textContent = "还没有内容";
  $("#summary").textContent = "在左边写一个问题，按「画给我看」。";
  $("#q").placeholder = "想弄懂什么？例如：为什么天空是蓝的";
  $("#go").textContent = "画给我看";
  $("#excap").textContent = "讲解";
  $("#exbody").innerHTML = '<span class="placeholder-note">选一个话题，这里会显示每一页的详细讲解。</span>';
  $("#expoints").innerHTML = ""; $("#dots").innerHTML = ""; $("#turns").innerHTML = "";
  syncDrawButtons();
  renderLoop(); renderHome(); loadList();
};

// ---------------- 主题 ----------------
function applyTheme(t){
  document.documentElement.setAttribute("data-theme", t);
  try{ localStorage.setItem("vibe-theme", t); }catch(e){}
  const b = $("#themeBtn"); if(b) b.textContent = t === "dark" ? "◑" : "◐";
}
(function initTheme(){
  let t = null;
  try{ t = localStorage.getItem("vibe-theme"); }catch(e){}
  if(!t) t = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  applyTheme(t);
})();
$("#themeBtn").onclick = () => {
  const now = document.documentElement.getAttribute("data-theme");
  applyTheme(now === "dark" ? "light" : "dark");
};

// ---------------- 命令面板 ----------------
let cmdkState = {items: [], sel: 0, topics: []};

async function loadCmdTopics(){
  try{
    const d = await (await fetch("/api/topics")).json();
    cmdkState.topics = d.topics || [];
  }catch(e){ cmdkState.topics = []; }
}

function cmdkBuild(q){
  const kw = (q || "").trim().toLowerCase();
  const acts = [
    {k:"动作", label:"提一个新问题", sub:"聚焦左侧输入框", run: () => { closeCmdk(); $("#q").focus(); }},
    {k:"动作", label:"打开体系", sub:"概念地图", run: () => { closeCmdk(); showCourses(); }},
    {k:"动作", label:"打开笔记", sub:"Markdown 导出", run: () => { closeCmdk(); showNotes(); }},
    {k:"动作", label:"打开看板", sub:"进度与复习", run: () => { closeCmdk(); showStats(); }},
    {k:"动作", label:"切换深浅色", sub:"外观", run: () => { closeCmdk(); $("#themeBtn").click(); }}
  ];
  const tops = cmdkState.topics.map(t => ({
    k:"话题", label: t.title || t.question, sub: (t.steps || 0) + " 页",
    id: t.id, run: () => { closeCmdk(); open(t.id); }
  }));
  const all = tops.concat(acts);
  if(!kw) return all.slice(0, 14);
  return all.filter(x => (x.label + " " + (x.sub || "")).toLowerCase().includes(kw)).slice(0, 14);
}

function cmdkRender(){
  const list = $("#cmdkList");
  const items = cmdkState.items;
  if(!items.length){ list.innerHTML = '<div class="cmdk-empty">没有匹配项</div>'; return; }
  list.innerHTML = items.map((x, i) =>
    `<div class="cmdk-i ${i === cmdkState.sel ? "on" : ""}" data-i="${i}">
       <span class="k">${x.k}</span><span>${esc(x.label)}</span>
       <span class="sub">${esc(x.sub || "")}</span></div>`).join("");
  list.querySelectorAll(".cmdk-i").forEach(el => {
    const i = +el.dataset.i;
    el.onmouseenter = () => { cmdkState.sel = i; cmdkRender(); };
    el.onclick = () => items[i].run();
  });
}

async function openCmdk(){
  $("#cmdk").classList.add("on");
  $("#cmdk").setAttribute("aria-hidden", "false");
  $("#cmdkInput").value = "";
  cmdkState.sel = 0;
  if(!cmdkState.topics.length) await loadCmdTopics();
  cmdkState.items = cmdkBuild("");
  cmdkRender();
  $("#cmdkInput").focus();
}
function closeCmdk(){
  $("#cmdk").classList.remove("on");
  $("#cmdk").setAttribute("aria-hidden", "true");
}

$("#cmdBtn").onclick = openCmdk;
$("#cmdk").onclick = e => { if(e.target.id === "cmdk") closeCmdk(); };
$("#cmdkInput").addEventListener("input", e => {
  cmdkState.items = cmdkBuild(e.target.value);
  cmdkState.sel = 0;
  cmdkRender();
});
$("#cmdkInput").addEventListener("keydown", e => {
  if(e.key === "Escape"){ closeCmdk(); return; }
  if(e.key === "ArrowDown"){ e.preventDefault(); cmdkState.sel = Math.min(cmdkState.items.length - 1, cmdkState.sel + 1); cmdkRender(); }
  if(e.key === "ArrowUp"){ e.preventDefault(); cmdkState.sel = Math.max(0, cmdkState.sel - 1); cmdkRender(); }
  if(e.key === "Enter"){
    e.preventDefault();
    const it = cmdkState.items[cmdkState.sel];
    if(it) it.run();
  }
});

function setFocus(on){
  document.body.classList.toggle("focus", on);
  if(on && cur){
    allMode = true;      // 放大时先给全图，避免只看到一页
    render();
  }
}
$("#zoomBtn").onclick = () => setFocus(!document.body.classList.contains("focus"));
$("#focusExit").onclick = () => setFocus(false);

// ---------------- 删除与回收站 ----------------
async function deleteTopic(id, title){
  if(!id) return;
  const ok = confirm("删除《" + (title || "这篇") + "》？\n会移到回收站，随时可以恢复。");
  if(!ok) return;
  const r = await fetch("/api/delete", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({id})});
  const j = await r.json();
  if(!j.ok){ alert(j.error || "删除失败"); return; }
  if(cur && cur.id === id){
    cur = null;
    $("#title").textContent = "今天从哪里开始";
    $("#summary").textContent = "有到期的就先复习，没有就在左侧提一个新问题。";
    $("#canvas").innerHTML = ""; $("#excap").textContent = "讲解"; $("#exbody").textContent = "";
    $("#expoints").innerHTML = ""; $("#turns").innerHTML = ""; $("#dots").innerHTML = "";
    $("#loopbar").innerHTML = ""; renderHome();
  }
  loadList();
}

// ---------------- 备份与恢复 ----------------
async function showBackups(){
  const d = await apiGet("/api/backup");
  const list = d.backups || [];
  const rows = list.length ? list.map(b => {
    const f = b.files || {};
    const size = b.size > 1024 * 1024 ? (b.size / 1048576).toFixed(1) + " MB" : (b.size / 1024).toFixed(0) + " KB";
    const when = new Date(b.at * 1000).toLocaleString("zh-CN", {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit"});
    return `<div class="trash-row" data-name="${esc(b.name)}">
      <span class="t">${when} · ${size}<br>
        <span style="font-size:11px;color:var(--muted)">${f.topics||0} 篇话题 · ${f.courses||0} 门体系 · ${f.notes||0} 个笔记</span></span>
      <button class="btn" data-act="restore">恢复</button>
    </div>`;
  }).join("") : '<div class="q" style="padding:14px 4px">还没有备份。</div>';

  openModal("备份 · " + list.length + " 份",
    rows + `<div class="q" style="margin-top:12px;font-size:12px">备份保存在 ~/.vibe-pi/backups/，包含话题、体系、笔记与设置。恢复会覆盖同名文件，不会删除备份里没有的内容。</div>`,
    '<button class="btn primary" id="doBackup">立即备份</button>');

  $("#doBackup").onclick = async () => {
    const btn = $("#doBackup"); btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 打包中';
    const r = await apiPost("/api/backup", {});
    if(r.ok){ const kb = (r.size / 1024).toFixed(0); showBackups(); setTimeout(() => alert("已备份：" + r.name + "（" + kb + " KB）"), 120); }
    else { btn.disabled = false; btn.textContent = "重试"; }
  };
  document.querySelectorAll(".trash-row[data-name]").forEach(row => {
    const btn = row.querySelector("[data-act=restore]");
    btn.onclick = async () => {
      if(!confirm("用这份备份覆盖当前内容？同名文件会被替换。")) return;
      const r = await apiPost("/api/backup", {action: "restore", name: row.dataset.name});
      if(r.ok){
        const x = r.restored || {};
        alert(`已恢复：${x.topics||0} 篇话题、${x.courses||0} 门体系、${x.notes||0} 个笔记`);
        showBackups(); loadList();
      }else alert(r.error || "恢复失败");
    };
  });
}

async function showTrash(){
  const d = await (await fetch("/api/trash")).json();
  const items = d.items || [];
  const rows = items.length ? items.map(x => `
    <div class="trash-row" data-id="${esc(x.id)}">
      <span class="t">${esc(x.title)}</span>
      <button class="btn" data-act="restore">恢复</button>
      <button class="btn" data-act="purge">彻底删除</button>
    </div>`).join("") : '<div class="q" style="padding:14px 4px">回收站是空的。</div>';
  openModal("回收站 · " + items.length + " 条", rows, "");
  document.querySelectorAll(".trash-row").forEach(row => {
    const id = row.dataset.id;
    row.querySelector("[data-act=restore]").onclick = async () => {
      const r = await fetch("/api/restore", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({id})});
      const j = await r.json();
      if(j.ok){ showTrash(); loadList(); } else alert(j.error || "恢复失败");
    };
    row.querySelector("[data-act=purge]").onclick = async () => {
      if(!confirm("彻底删除？这一步不能撤销。")) return;
      await fetch("/api/purge", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({id})});
      showTrash();
    };
  });
}

// ---------------- 体系行 ----------------
async function renderSysline(){
  const el = $("#sysline");
  if(!el) return;
  if(!cur || cur.isCourse){ el.innerHTML = ""; return; }
  const c = cur.course;
  if(c && c.id){
    try{
      const d = await (await fetch("/api/course/" + encodeURIComponent(c.id))).json();
      const course = d.course;
      const idx = (course.nodes || []).findIndex(n => n.id === c.node);
      const pct = course.total ? Math.round(course.learned / course.total * 100) : 0;
      el.innerHTML = `<span class="syschip" id="backToCourse">体系 · ${esc(course.title)}</span>
        <span>第 ${idx >= 0 ? idx + 1 : "-"} / ${course.total} 个概念</span>
        <span class="bar"><i style="width:${pct}%"></i></span>
        <span>已学 ${course.learned}</span>
        <a class="link" id="detachCourse">从体系移出</a>`;
      $("#backToCourse").onclick = () => openCourse(c.id);
      $("#detachCourse").onclick = () => detachFromCourse();
      return;
    }catch(e){}
  }
  el.innerHTML = `<span class="none">独立话题，还没挂进体系</span>
    <a class="link" id="attachCourse">挂到某个体系</a>`;
  $("#attachCourse").onclick = attachToCourse;
}

async function detachFromCourse(){
  if(!cur || !cur.course) return;
  const r = await fetch("/api/course/link", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({courseId: cur.course.id, nodeId: cur.course.node, topicId: ""})});
  // 服务端只做挂载；移出改为直接改记录
  await fetch("/api/unlink", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({topicId: cur.id})});
  cur.course = null; delete cur.course;
  renderSysline();
}

async function attachToCourse(){
  const d = await (await fetch("/api/courses")).json();
  const list = d.courses || [];
  if(!list.length){
    openModal("挂到体系", '<div class="q">还没有体系。先在顶栏「体系」里建一门课。</div>', "");
    return;
  }
  const rows = list.map(c => `<div class="sys-row" data-cid="${esc(c.id)}">
      <span class="n">${esc(c.title)}</span><span class="st">已学 ${c.learned}/${c.total}</span></div>`).join("");
  openModal("挂到哪个体系", rows + '<div class="q" style="margin-top:10px">选一门课，再从它的概念里挑一个。</div>', "");
  document.querySelectorAll(".sys-row").forEach(row => {
    row.onclick = () => pickNode(row.dataset.cid);
  });
}

async function pickNode(cid){
  const d = await (await fetch("/api/course/" + encodeURIComponent(cid))).json();
  const course = d.course;
  const rows = (course.nodes || []).map(n => {
    const used = n.topicId && n.topicId !== (cur && cur.id);
    return `<div class="sys-row" data-nid="${esc(n.id)}" ${used ? 'style="opacity:.45;pointer-events:none"' : ""}>
      <span class="n">${esc(n.label)}</span>
      <span class="st">${MASTERY_TXT[n.mastery] || n.mastery}${used ? " · 已被占用" : ""}</span></div>`;
  }).join("");
  openModal("选择概念 · " + esc(course.title), rows, "");
  document.querySelectorAll(".sys-row[data-nid]").forEach(row => {
    row.onclick = async () => {
      await fetch("/api/course/link", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({courseId: cid, nodeId: row.dataset.nid, topicId: cur.id})});
      cur.course = {id: cid, node: row.dataset.nid, title: course.title};
      closeModal(); renderSysline(); loadList();
    };
  });
}


// ---------------- 改标题与标签 ----------------
async function editMeta(){
  if(!cur || cur.isCourse) return;
  const tags = (cur.tags || (cur.spec && cur.spec.tags) || []).join(", ");
  openModal("话题信息",
    `<div class="meta-row"><span>标题</span><input id="metaTitle" value="${esc(cur.spec.title || "")}"></div>
     <div class="meta-row"><span>标签</span><input id="metaTags" value="${esc(tags)}" placeholder="逗号分隔，最多 6 个"></div>
     <div class="q" style="font-size:11.5px;margin-top:6px">标签用来分组与检索；改标题只影响显示，不动正文与结构。</div>`,
    '<button class="btn primary" id="saveMeta">保存</button>');
  $("#saveMeta").onclick = async () => {
    const title = $("#metaTitle").value.trim();
    const tg = $("#metaTags").value.split(/[,，\s]+/).filter(Boolean);
    const r = await fetch("/api/topic/meta", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: cur.id, title, tags: tg})});
    const j = await r.json();
    if(!j.ok){ alert(j.error || "保存失败"); return; }
    cur.spec.title = j.title; cur.tags = j.tags;
    $("#title").textContent = j.title;
    closeModal(); loadList();
  };
}

async function open(id){
  const r = await fetch("/api/topic/" + encodeURIComponent(id));
  if(!r.ok) return;
  cur = await r.json(); step = 0; allMode = false;
  $("#title").textContent = cur.spec.title || cur.question;
  $("#summary").textContent = cur.spec.summary || cur.question;
  turnFocus = null;
  render(); renderTurns(); loadList();
  document.body.classList.remove("course");
  document.body.classList.remove("home");
  document.body.classList.remove("focus");
  applyQuality(cur.id, cur.quality);
  renderLoop();
  refreshDoubtBadge();
  renderSysline();
  $("#go").textContent = "继续追问";
  $("#q").placeholder = "接着问：那如果……";
  syncDrawButtons();
}

async function ask(forceMode){
  const raw = $("#q").value.trim();
  if(!raw || busy) return;
  const parsed = splitIntent(raw);
  const q = parsed.q;
  const mode = forceMode || parsed.mode;
  if(!q){ $("#warn").textContent = "触发词后面还要写清楚要画什么。"; return; }
  // 有当前话题、又不是「重新画」→ 走追问
  if(cur && mode !== "new"){ return followUp(q, mode); }
  busy = true; const btn = $("#go");
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 画图中…';
  $("#warn").textContent = cur ? "重新画一篇：当前这篇不动，另开一条。" : "第一次提问模型要现想现画，通常 20-60 秒。";
  try{
    const body = {question: q};
    if(mode) body.mode = mode;
    const r = await fetch("/api/ask", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify(body)});
    const d = await r.json();
    if(d.error){ $("#warn").textContent = d.message || "失败了，再试一次"; return; }
    $("#warn").textContent = (d.warnings && d.warnings.length)
      ? "已自动修正：" + d.warnings.join("；") : `用时 ${d.elapsed}s`;
    cur = d; step = 0; allMode = false; turnFocus = null;
    cur.turns = d.turns || [];
    $("#title").textContent = d.spec.title; $("#summary").textContent = d.spec.summary;
    $("#q").value = ""; render(); renderTurns(); loadList();
    applyQuality(d.id, d.quality);
    $("#go").textContent = "继续追问";
    $("#q").placeholder = "接着问：那如果……";
  } catch(e){
    $("#warn").textContent = "连不上本地服务，确认 server.py 还在跑。";
  } finally { busy = false; btn.disabled = false;
    btn.textContent = cur ? "继续追问" : "画给我看"; syncDrawButtons(); }
}

$("#go").onclick = () => ask();
$("#newdraw").onclick = () => ask("new");
$("#q").addEventListener("keydown", e=>{ if(e.key==="Enter" && (e.metaKey||e.ctrlKey)) ask(); });
$("#prev").onclick = ()=>{ if(!cur) return; allMode=false; step = Math.max(0, step-1); render(); };
$("#next").onclick = ()=>{ if(!cur) return; allMode=false; step = Math.min(cur.spec.steps.length-1, step+1); render(); };
$("#all").onclick  = ()=>{ if(!cur) return; allMode = !allMode; render(); };
$("#svg").onclick = ()=>{ const m = svgMarkup(); if(!m) return;
  saveHref(URL.createObjectURL(new Blob([m], {type:"image/svg+xml;charset=utf-8"})), fileName("svg")); };
$("#longpng").onclick = exportLongPng;
$("#png").onclick = async()=>{ const d = await svgToPng(2); if(d) saveHref(d, fileName("png")); };
window.__vibepiExport = {svgMarkup, svgToPng, fileName};
addEventListener("keydown", e=>{
  const tag = (e.target.tagName || "").toUpperCase();
  const typing = tag === "TEXTAREA" || tag === "INPUT";
  // Esc 关弹窗（任何时候）
  if(e.key === "Escape"){
    if(document.body.classList.contains("focus")){ setFocus(false); return; }
    $("#modal").classList.remove("on"); closeCmdk(); return;
  }
  // Ctrl+K 命令面板；/ 聚焦侧栏搜索
  if(e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)){ e.preventDefault(); openCmdk(); return; }
  if(e.key === "/" && !typing){ e.preventDefault(); $("#q_search").focus(); return; }
  if(typing) return;
  if(!cur) return;
  const _ex = document.querySelector(".explain");
  if(_ex && _ex.scrollHeight > _ex.clientHeight + 20){
    if(e.key === "PageDown" || (e.key === "ArrowDown" && !cur)){
      e.preventDefault(); _ex.scrollBy({top: Math.round(_ex.clientHeight * .85), behavior: "smooth"}); return;
    }
    if(e.key === "PageUp" || (e.key === "ArrowUp" && !cur)){
      e.preventDefault(); _ex.scrollBy({top: -Math.round(_ex.clientHeight * .85), behavior: "smooth"}); return;
    }
  }
  if(e.key === "ArrowRight") $("#next").click();
  if(e.key === "ArrowLeft")  $("#prev").click();
  if(e.key.toLowerCase() === "g") $("#all").click();
  if(e.key.toLowerCase() === "f") setFocus(!document.body.classList.contains("focus"));
  if(e.key.toLowerCase() === "e") editStep();
  if(/^[1-9]$/.test(e.key)){
    const n = +e.key - 1;
    if(n < (cur.spec.steps || []).length){ allMode = false; step = n; render(); }
  }
});

// 工具条按「学习 / 编辑 / 导出」重排，并插分隔线
(function orderTools(){
  const box = document.querySelector(".ex-tools");
  if(!box) return;
  const order = ["quizBtn", "doubtBtn", null, "editBtn", "polishBtn", "editsBtn", "expandBtn", null, "noteBtn", "metaBtn"];
  const map = {};
  [...box.children].forEach(el => { if(el.id) map[el.id] = el; });
  box.innerHTML = "";
  order.forEach(id => {
    if(id === null){
      const sp = document.createElement("span");
      sp.className = "tsep";
      box.appendChild(sp);
      return;
    }
    if(map[id]) box.appendChild(map[id]);
  });
})();

loadList();
renderLoop();
renderHome();
try{ if(!localStorage.getItem("vibe-tour-done")) setTimeout(tourStart, 900); }catch(e){}
