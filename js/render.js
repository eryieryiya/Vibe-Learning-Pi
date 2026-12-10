// render.js · 绘图与格式化
import { $, esc } from "./core.js";
import { S } from "./state.js";
import { openReschedule, startQuiz } from "./quiz.js";
import { attachToCourse, detachFromCourse, editMeta, open, renderExplain, showNote } from "./topic.js";
import { courseNodeClick, openCourse, openNodeCard, showDoubts, showQuality, showTerm } from "./views.js";

export const TONE = {
  main:  {fill:"#eef6f4", stroke:"#2f6f61", ink:"#1f4f45"},
  input: {fill:"#fdf3e7", stroke:"#b6653a", ink:"#8a4a26"},
  output:{fill:"#eef1fb", stroke:"#4457a8", ink:"#33418a"},
  warn:  {fill:"#fdeeee", stroke:"#b23b3b", ink:"#8f2c2c"},
  none:  {fill:"#f6f4ef", stroke:"#b9b2a6", ink:"#6b6358"},
  fresh: {fill:"#eef4fb", stroke:"#3f6ea8", ink:"#2c4d78"},
  weak:  {fill:"#fdeeee", stroke:"#b23b3b", ink:"#8f2c2c"},
  learning:{fill:"#fdf3e7", stroke:"#b6653a", ink:"#8a4a26"},
  mastered:{fill:"#eef6f4", stroke:"#2f6f61", ink:"#1f4f45"},
  pending:{fill:"#fbf8ef", stroke:"#c2a24a", ink:"#7a6420"}
};


export function nodeBox(n){
  const w = Math.min(260, Math.max(120, 44 + n.label.length * 16));
  return {w, h: n.plain ? 62 : 46};
}

export function computeRanks(spec){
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
// focus 允许写成 "a" 或 ["a"]；模型偶尔不给数组，这里统一兜住
export function toArr(v){
  if(Array.isArray(v)) return v;
  return (v === undefined || v === null || v === "") ? [] : [v];
}

export function layout(spec){
  const pad = 46, gapX = 92, gapY = 36, minW = 880, minH = 520;
  const rank = computeRanks(spec);
  const seenAt = {};
  let k = 0;
  (spec.steps || []).forEach(st => toArr(st.focus).forEach(id => { if(seenAt[id] === undefined) seenAt[id] = ++k; }));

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

export function anchor(p, tx, ty){
  const dx = tx - p.cx, dy = ty - p.cy;
  if(!dx && !dy) return [p.cx, p.cy];
  const sx = dx ? (p.w / 2) / Math.abs(dx) : Infinity;
  const sy = dy ? (p.h / 2) / Math.abs(dy) : Infinity;
  const t = Math.min(sx, sy);
  return [p.cx + dx * t, p.cy + dy * t];
}

export function render(){
  if(!S.cur) return;
  const spec = S.cur.spec;
  const L = layout(spec), pos = L.pos, W = L.W, H = L.H;
  const ids = Object.keys(pos);

  const steps = spec.steps;
  const cum = new Set();
  for(let i = 0; i <= S.step; i++) toArr(steps[i].focus).forEach(id => cum.add(id));
  let current = S.allMode ? new Set(spec.nodes.map(n => n.id)) : new Set(toArr(steps[S.step].focus));
  if(S.turnFocus){
    const owned = (spec.nodes || []).filter(n => n.origin === S.turnFocus).map(n => n.id);
    if(owned.length) current = new Set(owned);
  }
  const visible = (S.allMode || S.turnFocus) ? new Set(spec.nodes.map(n => n.id)) : cum;
  const firstSeen = {};
  let ord = 0;
  steps.forEach(st => toArr(st.focus).forEach(id => { if(firstSeen[id] === undefined) firstSeen[id] = ++ord; }));

  // 只框住本页可见的节点，图才撑得开、字才够大
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  Object.entries(pos).forEach(([id, p]) => {
    if(!visible.has(id)) return;
    bx0 = Math.min(bx0, p.cx - p.w / 2); by0 = Math.min(by0, p.cy - p.h / 2);
    bx1 = Math.max(bx1, p.cx + p.w / 2); by1 = Math.max(by1, p.cy + p.h / 2);
  });
  if(!isFinite(bx0)){ bx0 = 0; by0 = 0; bx1 = W; by1 = H; }
  const PAD = 42;
  let vx = Math.max(0, bx0 - PAD), vy = Math.max(0, by0 - PAD);
  let vw = Math.min(W - vx, (bx1 - bx0) + PAD * 2), vh = Math.min(H - vy, (by1 - by0) + PAD * 2);
  // 别放太大：字太小看不清，字太大会像玩具
  const MINW = 720, MINH = 420;
  if(vw < MINW){
    const cx0 = vx + vw / 2;
    vx = Math.max(0, Math.min(W - MINW, cx0 - MINW / 2));
    vw = Math.min(MINW, W);
  }
  if(vh < MINH){
    const cy0 = vy + vh / 2;
    vy = Math.max(0, Math.min(H - MINH, cy0 - MINH / 2));
    vh = Math.min(MINH, H);
  }

  let s = '<svg viewBox="' + vx.toFixed(0) + ' ' + vy.toFixed(0) + ' ' + vw.toFixed(0) + ' ' + vh.toFixed(0) + '" xmlns="http://www.w3.org/2000/svg" role="img">'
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
    const p = pos[n.id], t = n.pending ? TONE.pending : (TONE[n.tone] || TONE.main);
    const hot = current.has(n.id);
    const x = p.cx - p.w/2, y = p.cy - p.h/2;
    s += '<g data-node="' + esc(n.id) + '" style="opacity:' + (hot ? 1 : 0.42) + '">'
      + '<rect x="' + x + '" y="' + y + '" width="' + p.w + '" height="' + p.h + '" rx="12"'
      + ' fill="' + t.fill + '" stroke="' + t.stroke + '" stroke-width="' + (hot ? 2 : 1) + '"'
      + (n.pending ? ' stroke-dasharray="6 4"' : '') + '/>';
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
  $("#cap").textContent = S.allMode ? (spec.summary || "全图") : (spec.steps[S.step].caption || "—");
  $("#pn").textContent = S.allMode ? "全图" : ("第 " + (S.step + 1) + " / " + spec.steps.length + " 页");
  $("#dots").innerHTML = spec.steps.map((_, i) =>
    '<span class="dot ' + ((!S.allMode && i === S.step) ? 'on' : '') + '" data-i="' + i + '"></span>').join("");
  document.querySelectorAll(".dot").forEach(d => d.onclick = () => { S.allMode = false; S.step = +d.dataset.i; render(); });
  renderExplain();
  if(typeof renderLoop === "function") renderLoop();
  document.querySelectorAll("#canvas [data-node]").forEach(g => {
    g.style.cursor = "pointer";
    g.addEventListener("click", () => {
      const n = (spec.nodes || []).find(x => x.id === g.dataset.node);
      if(!n) return;
      if(S.cur.isCourse){ courseNodeClick(n); return; }
      openNodeCard(n);
    });
  });
}

export function svgMarkup(){
  const svg = document.querySelector('#canvas svg');
  if(!svg) return null;
  const clone = svg.cloneNode(true);
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", 1000); clone.setAttribute("height", 620);
  return '<?xml version="1.0" encoding="UTF-8"?>' + String.fromCharCode(10)
    + new XMLSerializer().serializeToString(clone);
}

export const PH = "\u0001PH";
export function renderDetailMd(text){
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

export function refreshDoubtBadge(){
  const n = ((S.cur && S.cur.doubts) || []).filter(d => d.status === "open" || d.status === "investigating").length;
  const b = $("#doubtN");
  if(b){ b.textContent = n; b.style.display = n ? "inline-flex" : "none"; }
}

$("#doubtBtn").onclick = () => S.cur && !S.cur.isCourse ? showDoubts(S.cur.id) : showDoubts();

$("#noteBtn").onclick = showNote;
$("#metaBtn").onclick = editMeta;
$("#quizBtn").onclick = () => startQuiz();

export function itemHTML(t){
  const tags = (t.tags || []).slice(0, 3).map(x => `<span class="tagchip">${esc(x)}</span>`).join("");
  const flag = t.quality === "revise" ? " · 已修订" : (t.quality === "pass" ? " · 已核验" : "");
  const st = t.due ? '<span class="st due" title="到期待复习"></span>'
    : (t.reviews ? '<span class="st ok" title="已测过"></span>' : '<span class="st untested" title="还没自测"></span>');
  return `<div class="item ${S.cur&&S.cur.id===t.id?'active':''}" data-id="${esc(t.id)}">${st}
     <span class="del" data-del="${esc(t.id)}" title="删除（移入回收站）">×</span>
     <span class="t">${esc(t.title||t.question)}</span>
     <span class="q">${t.steps} 页<span class="qflag">${flag}</span>${tags ? " · " + tags : ""}</span>
   </div>`;
}

// 讲解区滚动：检测还有没有内容，键盘也能翻
export function bindExplainScroll(){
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


// ---- 两个窗口：左栏「画新的」永远开新篇；右栏「追问」只对当前这篇 ----
export function syncPanels(){
  const fq = $("#fq"), fgo = $("#fgo"), hint = $("#fuHint");
  const on = !!S.cur;
  if(fq){
    fq.disabled = !on || S.busy;
    fq.placeholder = on ? "接着问：那如果……" : "先画一篇，再在这里追问";
  }
  if(fgo) fgo.disabled = !on || S.busy;
  if(hint) hint.textContent = on ? "Enter 发送 · Shift+Enter 换行" : "还没有话题";
}

export function chartBlock(d){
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

export const MASTERY_TXT = {none:"未学", new:"学过未测", weak:"薄弱", learning:"巩固中", mastered:"已掌握"};

export const LOOP_STEPS = ["学", "验", "测", "记", "复"];

export function fmtNext(ts){
  if(!ts) return "未排";
  const d = Math.ceil((ts - Date.now() / 1000) / 86400);
  if(d <= 0) return "今天该复习";
  if(d === 1) return "明天复习";
  return d + " 天后复习";
}

export function renderLoop(){
  const bar = $("#loopbar");
  if(!bar) return;
  if(!S.cur || S.cur.isCourse){ bar.innerHTML = ""; bar.style.display = "none"; return; }
  bar.style.display = "flex";

  const spec = S.cur.spec || {};
  const steps = spec.steps || [];
  const withDetail = steps.filter(s => s.detail).length;
  const q = S.cur.quality || {};
  const quiz = (spec.quiz || []).length;
  const answered = (S.cur.reviews || []).length;
  const hasNote = !!S.cur.myNote;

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
    {k:"复", text: fmtNext(S.cur.nextReviewAt), cls: (S.cur.nextReviewAt || 0) <= Date.now() / 1000 ? "todo" : "done",
     act: openReschedule}
  ];

  bar.innerHTML = chips.map((c, i) =>
    `<span class="chip ${c.cls}" data-i="${i}"><i></i><span class="n">${c.k}</span>${esc(c.text)}</span>`).join("");
  bar.querySelectorAll(".chip").forEach(el => {
    el.onclick = () => chips[+el.dataset.i].act();
  });
}

export async function renderSysline(){
  const el = $("#sysline");
  if(!el) return;
  if(!S.cur || S.cur.isCourse){ el.innerHTML = ""; return; }
  const c = S.cur.course;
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

