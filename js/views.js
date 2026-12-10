// views.js · 界面：首页、列表、设置、看板
import { $, apiGet, apiPost, closeModal, esc, openModal } from "./core.js";
import { S } from "./state.js";
import { MASTERY_TXT, TONE, anchor, chartBlock, fmtNext, itemHTML, layout, refreshDoubtBadge, render, renderLoop, syncPanels } from "./render.js";
import { setFooter, startQuiz } from "./quiz.js";
import { ask, clearFu, deleteTopic, editStep, open, showEdits } from "./topic.js";

export function applyQuality(id, quality){
  if(S.cur && S.cur.id === id) S.cur.quality = quality;
  renderLoop();
  const el = $("#qbadge");
  if(!el) return;
  if(S.badgeTimer){ clearTimeout(S.badgeTimer); S.badgeTimer = null; }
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

export async function pollQuality(id, n){
  if(n > 20){
    const el = $("#qbadge");
    el.className = "badge fail"; el.textContent = "✗ 核查超时";
    return;
  }
  S.badgeTimer = setTimeout(async () => {
    try{
      const d = await (await fetch("/api/quality/" + encodeURIComponent(id))).json();
      const q = d.quality || {};
      if(q.status === "pending"){ pollQuality(id, n + 1); return; }
      applyQuality(id, q);
      if(S.cur && S.cur.id === id) S.cur.quality = q;
    }catch(e){ pollQuality(id, n + 1); }
  }, 3000);
}

export function showQuality(){
  const q = (S.cur && S.cur.quality) || {};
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

export const SET_FIELDS = [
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

export function getPath(obj, path){
  return path.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);
}
export function setPath(obj, path, val){
  const ks = path.split(".");
  let o = obj;
  ks.slice(0, -1).forEach(k => { o[k] = o[k] || {}; o = o[k]; });
  o[ks[ks.length - 1]] = val;
}

export const PLAN_NAMES = {auto:"自动（按你的表现算）", relaxed:"轻松：3 / 7 / 16 / 35 / 60 天",
  steady:"稳步：1 / 3 / 7 / 15 / 30 / 60 天", dense:"密集：1 / 2 / 4 / 8 / 16 / 32 天",
  custom:"自定义间隔"};

export function PLAN_BLOCK(st){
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
      <input type="text" data-p="plan.custom" data-t="csv" value="${esc(Array.isArray(p.custom) ? p.custom.join(",") : String(p.custom || ""))}"></label>
    <label class="set-row"><span>到期提醒</span>
      <input type="checkbox" data-p="plan.remindOn" data-t="bool" ${p.remindOn !== false ? "checked" : ""}></label>
    <label class="set-row"><span>每天几点</span>
      <input type="text" data-p="plan.remindAt" data-t="str" value="${esc(p.remindAt || "08:30")}" style="width:90px"></label>
    <div class="set-row"><span>周几提醒</span><div class="wdbox">${days}</div></div>
  </div>`;
}

export async function openSettings(){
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
        html += '<input type="number" S.step="any" value="' + esc(v) + '" data-p="' + path + '" data-t="num"'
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
export const _statsHook = (e) => { if(e) e.preventDefault(); showStats(); };
if($("#statsBtn")) $("#statsBtn").onclick = _statsHook;
if($("#statsBtn2")) $("#statsBtn2").onclick = _statsHook;
$("#notesBtn").onclick = showNotes;
$("#q_search").addEventListener("input", e => {
  clearTimeout(S.searchTimer);
  const v = e.target.value.trim();
  S.searchTimer = setTimeout(() => runSearch(v), 300);
});

export async function loadDue(){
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
  if(!S.cur) return;
  const btn = $("#expandBtn");
  btn.disabled = true; btn.textContent = "补写中…";
  try{
    const r = await fetch("/api/expand", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: S.cur.id})});
    const d = await r.json();
    if(d.error){ btn.textContent = "失败，再点一次"; btn.disabled = false; return; }
    await open(S.cur.id);
    $("#warn").textContent = "已补齐 " + d.steps + " 页详解、" + d.quiz + " 道自测题";
  }catch(e){
    btn.textContent = "失败，再点一次";
  }finally{
    btn.disabled = false; btn.textContent = "补详解";
  }
};

$("#polishBtn").onclick = async () => {
  if(!S.cur || S.cur.isCourse) return;
  const btn = $("#polishBtn");
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 改写中';
  try{
    const r = await fetch("/api/restyle", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: S.cur.id})});
    const j = await r.json();
    if(j.ok && j.changed){
      S.cur.spec = j.spec;
      render();
      btn.textContent = "已改写";
    }else{
      btn.textContent = j.changed === false ? "本来就没有 AI 腔" : "改写失败";
    }
  }catch(e){ btn.textContent = "改写失败"; }
  setTimeout(() => { btn.disabled = false; btn.textContent = "润色"; }, 2600);
};

// ---------------- 疑点 ----------------
export const DOUBT_TXT = {open:"未决", investigating:"追查中", resolved:"已解决", accepted:"存疑保留", dropped:"已排除"};

export async function loadTopicDoubts(){
  if(!S.cur || S.cur.isCourse) return;
  try{
    const d = await (await fetch("/api/topic/" + encodeURIComponent(S.cur.id))).json();
    S.cur.doubts = d.doubts || [];
    S.cur.spec = d.spec || S.cur.spec;
    render(); renderLoop(); refreshDoubtBadge();
  }catch(e){}
}

export async function showDoubts(topicId){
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
        if(j.ok){ showDoubts(topicId); if(S.cur) refreshDoubtBadge(); }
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
      if(S.cur) { refreshDoubtBadge(); loadTopicDoubts(); }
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
      body: JSON.stringify({topicId, text, source:"user", page: (S.allMode ? null : S.step + 1)})});
    showDoubts(topicId);
    if(S.cur && S.cur.id === topicId) refreshDoubtBadge();
  };
}

export const PAGE_SIZE = 20;

export async function loadList(){
  S.list.mode = "topics"; S.list.query = ""; S.list.page = 0;
  const d = await apiGet("/api/topics");
  S.list.cache = d.topics || [];
  renderPage();
  loadDue();
}

export function renderPage(){
  const total = S.list.cache.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if(S.list.page > pages - 1) S.list.page = pages - 1;
  const slice = S.list.cache.slice(S.list.page * PAGE_SIZE, (S.list.page + 1) * PAGE_SIZE);
  const items = $("#items");

  items.innerHTML = slice.length
    ? slice.map(t => t.__search ? searchItemHTML(t) : itemHTML(t)).join("")
    : `<div class="q" style="padding:6px 4px">${S.list.mode === "search" ? "没找到匹配内容" : "还没有。先问一句。"}</div>`;

  // 分页条
  let pager = $("#pager");
  if(!pager){
    pager = document.createElement("div");
    pager.id = "pager"; pager.className = "pager";
    items.parentNode.appendChild(pager);
  }
  if(pages > 1){
    pager.style.display = "flex";
    pager.innerHTML = `<button class="btn" id="pgPrev" ${S.list.page === 0 ? "disabled" : ""}>上一页</button>
      <span class="sp">${S.list.page + 1} / ${pages} · 共 ${total} 条</span>
      <button class="btn" id="pgNext" ${S.list.page >= pages - 1 ? "disabled" : ""}>下一页</button>`;
    $("#pgPrev").onclick = () => { S.list.page--; renderPage(); };
    $("#pgNext").onclick = () => { S.list.page++; renderPage(); };
  }else{
    pager.style.display = "none";
  }

  items.querySelectorAll(".item").forEach(el => {
    el.querySelectorAll(".pg").forEach(a => {
      a.onclick = async (ev) => {
        ev.stopPropagation();
        await open(el.dataset.id);
        S.step = (+a.dataset.pg) - 1; S.allMode = false; render();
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
      if(pg){ S.step = pg - 1; S.allMode = false; render(); }
    };
  });
}

export function searchItemHTML(r){
  const pages = (r.__pages || []).slice(0, 6).map(n => `<a class="pg" data-pg="${n}">第 ${n} 页</a>`).join(" ");
  const more = (r.__pages || []).length > 6 ? ` 等 ${r.__pages.length} 页` : "";
  return `<div class="item" data-id="${esc(r.id)}" data-page="${(r.__pages || [])[0] || ""}">
     <span class="t">${r.__title || esc(r.title)}</span>
     <span class="q">${pages}${more}${r.__snippet ? " · " + r.__snippet : ""}</span>
   </div>`;
}

// ---------- 搜索 ----------
export async function runSearch(q){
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

  S.list.mode = "search"; S.list.query = q; S.list.page = 0;
  S.list.cache = groups.map((g, i) => ({...g, __search: true,
    __title: hl(g.title),
    __snippet: hl((g.snippet || "").slice(0, 100)),
    __pages: g.pages}));
  $("#listTitle").textContent = "搜索：" + q + "（" + groups.length + " 篇 / " + rs.length + " 处）";
  renderPage();
}

// ---------- 概念跳转 ----------
// 点开图上的一个节点：它是什么 + 它在这里起什么作用
export async function openNodeCard(n, opt){
  opt = opt || {};
  const cur = S.cur;
  const recId = opt.recId || (cur && cur.id);
  if(!recId) return;
  const spec = (cur && cur.spec) || null;
  const steps = (spec && spec.steps) || [];
  const focusOf = s => Array.isArray(s.focus) ? s.focus : (s.focus ? [s.focus] : []);
  const page = steps.findIndex(s => focusOf(s).includes(n.id));
  const step = page >= 0 ? steps[page] : null;
  const note = n.note || null;
  const line = note ? esc(note.define) : '<span class="nc-wait">正在写这个节点的定义…</span>';
  const role = note ? esc(note.role) : '<span class="nc-wait">…</span>';
  openModal("「" + n.label + "」", `
    <div class="nc-plain">${esc(n.plain || "")}</div>
    <div class="nc-sec"><div class="nc-h">定义</div><div class="nc-body" id="ncDef">${line}</div></div>
    <div class="nc-sec"><div class="nc-h">在这张图里的角色</div><div class="nc-body" id="ncRole">${role}</div></div>
    <div class="nc-meta">${step ? "出现在第 " + (page + 1) + " 页 · " + esc(step.caption || "") : "在这张图里没有被单独讲到"}</div>`,
    (step ? '<button class="btn" id="ncGo">跳到那页</button>' : "")
      + (opt.primary ? '<button class="btn primary" id="ncOpen">' + esc(opt.primary.label) + "</button>" : "")
      + '<button class="btn' + (opt.primary ? "" : " primary") + '" id="ncClose">好</button>');

  const close = $("#ncClose"); if(close) close.onclick = closeModal;
  const op = $("#ncOpen");
  if(op && opt.primary) op.onclick = () => { closeModal(); opt.primary.onClick(); };
  const go = $("#ncGo");
  if(go) go.onclick = () => { closeModal(); S.page = page; render(); };
  if(note) return;

  const fill = async () => {
    try{
      const res = await fetch("/api/node", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({id: recId, nodeId: n.id})});
      const d = await res.json();
      if(d.ok && d.node && d.node.note){
        n.note = d.node.note;
        const a = $("#ncDef"), b = $("#ncRole");
        if(a) a.textContent = n.note.define || "";
        if(b) b.textContent = n.note.role || "";
      }else{
        const a = $("#ncDef");
        if(a) a.innerHTML = '<span class="nc-fail">' + esc(d.message || "没写出来") + '</span> <button class="lnk" id="ncRetry">重试</button>';
        const r = $("#ncRetry"); if(r) r.onclick = () => { if(a) a.innerHTML = '<span class="nc-wait">正在写…</span>'; fill(); };
      }
    }catch(e){
      const a = $("#ncDef");
      if(a) a.innerHTML = '<span class="nc-fail">网络不通</span> <button class="lnk" id="ncRetry">重试</button>';
      const r = $("#ncRetry"); if(r) r.onclick = () => { if(a) a.innerHTML = '<span class="nc-wait">正在写…</span>'; fill(); };
    }
  };
  fill();
}

export async function showTerm(label){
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
      const p = +el.dataset.page; if(p){ S.step = p - 1; S.allMode = false; render(); }
    });
}

// ---------- 看板 ----------
export async function showNotes(){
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

export async function sweepBlock(){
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

export async function showWeekReport(){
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

export async function showStats(){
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

export async function showCourses(){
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

export async function openCourse(cid){
  const r = await fetch("/api/course/" + encodeURIComponent(cid));
  if(!r.ok) return;
  const {course} = await r.json();
  S.courseCur = course;
  const nodes = course.nodes.map(n => ({
    id: n.id, label: n.label, plain: n.plain, rank: n.rank,
    pending: !!n.generating,
    tone: n.mastery === "none" ? "none" : n.mastery === "new" ? "fresh" : n.mastery
  }));
  S.cur = {
    id: "course:" + course.id, isCourse: true,
    spec: {title: course.title, summary: course.summary || course.goal || "",
           nodes, edges: course.edges || [],
           steps: [{caption: "体系图", focus: nodes.map(n => n.id), detail: "", points: []}]}
  };
  S.step = 0; S.allMode = true; S.turnFocus = null;
  document.body.classList.add("course");
  document.body.classList.remove("topic", "panel");
  const nav2 = document.querySelector(".nav"); if(nav2) nav2.style.display = "";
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

export function renderCoursePanel(){
  if(!S.courseCur) return;
  const c = S.courseCur;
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

export async function courseNodeClick(n){
  if(!S.courseCur) return;
  const node = S.courseCur.nodes.find(x => x.id === n.id) || n;
  if(node.generating){
    openNodeCard(node, {recId: S.courseCur.id, primary: {label: "还在生成…", onClick: () => {}}});
    return;
  }
  const courseId = S.courseCur.id;
  openNodeCard(node, {recId: courseId, primary: {
    label: node.topicId ? "打开这一节" : "生成这一节",
    onClick: () => openCourseNode(node)
  }});
}

async function openCourseNode(node){
  if(!S.courseCur) return;
  if(node.topicId){
    const r = await fetch("/api/topic/" + encodeURIComponent(node.topicId));
    if(r.ok){
      $("#prev").style.display = ""; $("#next").style.display = "";
      S.courseCur = null;
      await open(node.topicId);
      return;
    }
  }
  if(busyNodes.has(node.id)) return;          // 同一节点不重复提交
  busyNodes.add(node.id);

  // 先在图上落一张占位卡：虚线边 + 计时，别让人对着静止的画面等
  const mark = (on) => {
    const cn = ((S.cur && S.cur.spec && S.cur.spec.nodes) || []).find(x => x.id === node.id);
    if(!cn) return;
    cn.pending = on;
    if(!on){ cn.plain = node.plain || ""; render(); }
  };
  const t0 = Date.now();
  const tick = setInterval(() => {
    const cn = ((S.cur && S.cur.spec && S.cur.spec.nodes) || []).find(x => x.id === node.id);
    if(!cn) return;
    cn.pending = true;
    cn.plain = "生成中 " + Math.round((Date.now() - t0) / 1000) + "s";
    render();
  }, 1000);
  mark(true);
  if(S.cur){ const cn0 = S.cur.spec.nodes.find(x => x.id === node.id); if(cn0) cn0.plain = "生成中 0s"; render(); }
  const sumEl = $("#summary");
  const sumTxt = sumEl ? sumEl.textContent : "";
  if(sumEl) sumEl.textContent = "正在生成「" + node.label + "」…大约 40 秒，图上的框会先亮着";
  const stopTick = () => {
    clearInterval(tick); mark(false);
    if(sumEl) sumEl.textContent = sumTxt;
  };
  $("#exbody").innerHTML = '<span class="placeholder-note">正在为「' + esc(node.label) + '」生成讲解，约 30–60 秒…</span>';
  try{
    const res = await fetch("/api/course/learn", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({courseId: S.courseCur.id, nodeId: node.id})});
    const j = await res.json();
    if(res.status === 409){                     // 已经有人在生成，等它落地
      $("#exbody").innerHTML = '<span class="placeholder-note">这一节正在生成，生成完会自动打开…</span>';
      const tid = await waitCourseNode(S.courseCur.id, node.id);
      stopTick();
      if(tid){ $("#prev").style.display = ""; $("#next").style.display = ""; S.courseCur = null; await open(tid); }
      else { $("#exbody").innerHTML = '<span class="placeholder-note">等了 3 分钟还没好，稍后再点一次。</span>'; }
      return;
    }
    if(!j.ok){ stopTick(); $("#exbody").innerHTML = '<span class="placeholder-note">生成失败：' + esc(j.message || "") + '</span>'; return; }
    $("#prev").style.display = ""; $("#next").style.display = "";
    S.courseCur = null;
    await open(j.topicId);
  }catch(e){
    stopTick();
    $("#exbody").innerHTML = '<span class="placeholder-note">网络错误，再试一次。</span>';
  }finally{
    busyNodes.delete(node.id);
  }
}

// 等在生成的那一节落地：每 4 秒查一次，最多 3 分钟
async function waitCourseNode(courseId, nodeId){
  for(let i = 0; i < 45; i++){
    await new Promise(r => setTimeout(r, 4000));
    try{
      const c = await (await fetch("/api/course/" + encodeURIComponent(courseId))).json();
      const n = (c.course && c.course.nodes || c.nodes || []).find(x => x.id === nodeId);
      if(n && n.topicId) return n.topicId;
    }catch(e){}
  }
  return null;
}

$("#courseBtn").onclick = showCourses;

// ---------------- 闭环导航 / 首页 / 忙态 ----------------

const busyNodes = new Set();
// ---------- 页面级视图：复习 / 体系 / 设置 ----------
function renderPanel(title, sub, html){
  S.cur = null;
  document.body.classList.remove("topic", "home", "course", "focus");
  document.body.classList.add("panel");
  const nav = document.querySelector(".nav"); if(nav) nav.style.display = "none";
  const bad = $("#qbadge"); if(bad){ bad.style.display = "none"; bad.textContent = ""; }
  const sl = $("#sysline"); if(sl) sl.innerHTML = "";
  const lb = $("#loopbar"); if(lb){ lb.style.display = "none"; lb.innerHTML = ""; }
  const bb = $("#backBtn"); if(bb) bb.style.display = "none";
  $("#title").textContent = title;
  $("#summary").textContent = sub || "";
  $("#canvas").innerHTML = html;
  $("#canvas").scrollTop = 0;
  const lay = document.querySelector(".layout"); if(lay) lay.classList.remove("open");
}

export async function showReview(){
  const d = await (await fetch("/api/concepts")).json();
  const now = Date.now() / 1000;
  const cs = d.concepts || [];
  const due = cs.filter(c => (c.status || {}).nextReviewAt && c.status.nextReviewAt <= now);
  const soon = cs.filter(c => !(c.status || {}).nextReviewAt || c.status.nextReviewAt > now);
  const card = (c, extra) => `<div class="rvcard" data-open="${esc(c.id)}">
      <div class="rvt">${esc(c.name || "")}</div>
      <div class="rvq">${esc(c.oneLine || "")}</div>
      <div class="rvm">${extra}</div>
    </div>`;
  const body = due.length
    ? `<div class="rvsec">到期 · ${due.length}</div><div class="rvgrid">${due.map(c => card(c, "该复习了")).join("")}</div>`
    : `<div class="hintline">今天没有到期的概念。学过的会按间隔自己排到这里。</div>`;
  const later = soon.length
    ? `<div class="rvsec">还没到期 · ${soon.length}</div><div class="rvgrid">${soon.slice(0, 12).map(c => card(c, "下次 " + fmtNext((c.status || {}).nextReviewAt))).join("")}</div>`
    : "";
  const startBar = due.length
    ? `<div class="rvstart"><button class="btn primary" id="rvGo">开始复习 · ${due.length}</button>
         <span class="hintline">按到期顺序，一次过完</span></div>`
    : "";
  renderPanel("今天要复习", due.length ? `${due.length} 个概念到期，先过一遍` : "没有到期的概念", startBar + body + later);
  const rv = $("#rvGo");
  if(rv) rv.onclick = () => {
    const first = due[0];
    if(first && first.topicId) startQuiz(first.topicId);
    else openConcept(first.id);
  };
  document.querySelectorAll("[data-open]").forEach(el => {
    el.onclick = () => openConcept(el.getAttribute("data-open"));
  });
}

export async function showSystems(){
  const d = await (await fetch("/api/courses")).json();
  const list = d.courses || [];
  const cards = list.map(c => {
    const pct = c.total ? Math.round(c.learned / c.total * 100) : 0;
    return `<div class="sycard" data-cid="${esc(c.id)}">
      <div class="syt">${esc(c.title)}</div>
      <div class="syq">${esc(c.summary || "")}</div>
      <div class="sybar"><i style="width:${pct}%"></i></div>
      <div class="sym">已学 ${c.learned} / ${c.total}</div>
    </div>`;
  }).join("");
  const body = (list.length ? `<div class="rvsec">我的体系 · ${list.length}</div><div class="rvgrid">${cards}</div>` : "")
    + `<div class="rvsec">新建体系</div>
       <div class="newform">
         <input id="cTitle" placeholder="领域，例如 TCP/IP、免疫系统、微积分入门">
         <input id="cGoal" placeholder="想达到什么（可不填），例如：能解释一次网页请求的全过程">
         <button class="btn primary" id="cGo">生成体系</button>
         <div class="hintline" id="cHint">生成 8–16 个概念与依赖关系，通常 20–40 秒。</div>
       </div>`;
  renderPanel("体系", "把一个领域拆成概念地图，按依赖顺序学", body);
  document.querySelectorAll("[data-cid]").forEach(el => {
    el.onclick = () => openCourse(el.getAttribute("data-cid"));
  });
  const go = $("#cGo");
  if(go) go.onclick = async () => {
    const title = ($("#cTitle").value || "").trim();
    if(!title) return;
    go.disabled = true; go.textContent = "设计中…";
    $("#cHint").textContent = "模型正在拆骨架，20–40 秒。";
    try{
      const res = await fetch("/api/course", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({title, goal: ($("#cGoal").value || "").trim()})});
      const j = await res.json();
      if(j.error){ $("#cHint").textContent = j.message || "失败了，再试一次"; go.disabled = false; go.textContent = "生成体系"; return; }
      await showSystems();
    }catch(e){
      $("#cHint").textContent = "网络或模型出错，再试一次";
      go.disabled = false; go.textContent = "生成体系";
    }
  };
}

export async function showSettingsPage(){
  const d = await (await fetch("/api/settings")).json();
  const st = d.settings || {};
  let html = '<div class="setwrap">' + PLAN_BLOCK(st);
  SET_FIELDS.forEach(([title, fields]) => {
    html += '<div class="setblock"><div class="setcap">' + esc(title) + '</div><div class="setgrid">';
    fields.forEach(([path, label, type]) => {
      const v = getPath(st, path);
      html += '<label class="setrow"><span>' + esc(label) + '</span>';
      if(type === "bool") html += '<input type="checkbox" data-p="' + path + '" data-t="bool"' + (v ? " checked" : "") + '>';
      else if(type === "num") html += '<input type="number" value="' + esc(String(v ?? "")) + '" data-p="' + path + '" data-t="num">';
      else html += '<input type="text" value="' + esc(String(v ?? "")) + '" data-p="' + path + '" data-t="str">';
      html += '</label>';
    });
    html += '</div></div>';
  });
  html += '<div class="setacts"><button class="btn primary" id="saveSet2">保存</button>'
        + '<button class="btn" id="resetSet2">恢复默认</button>'
        + '<span class="hintline" id="setMsg">改完立即生效，不用重启</span></div></div>';
  renderPanel("设置", "这些是策略，不是事实：想改就改", html);
  const save = $("#saveSet2");
  if(save) save.onclick = async () => {
    const patch = {};
    document.querySelectorAll("#canvas [data-p]").forEach(el => {
      const path = el.dataset.p;
      let v;
      if(el.dataset.t === "bool") v = el.checked;
      else if(el.dataset.t === "csv") v = el.value.split(/[,，\s]+/).filter(Boolean).map(Number).filter(n => n > 0);
      else if(el.dataset.t === "num") v = el.value === "" ? null : Number(el.value);
      else v = el.value;
      setPath(patch, path, v);
    });
    const wd = [...document.querySelectorAll("#canvas [data-wd]")].filter(x => x.checked).map(x => x.dataset.wd).join(",");
    setPath(patch, "plan.remindDays", wd || "1,2,3,4,5,6,7");
    const r = await fetch("/api/settings", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify(patch)});
    const res = await r.json();
    $("#setMsg").textContent = res.ok ? "已保存" : ("保存失败：" + (res.message || ""));
  };
  const reset = $("#resetSet2");
  if(reset) reset.onclick = async () => {
    const cur = await (await fetch("/api/settings")).json();
    const r = await fetch("/api/settings", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify(cur.defaults || {})});
    const res = await r.json();
    if(res.ok){ showSettingsPage(); $("#setMsg") && ($("#setMsg").textContent = "已恢复默认"); }
  };
}

// ---------- 知识地图（v4）：一个概念一张卡 ----------
function conceptTone(c){
  if(c.generating) return "pending";
  const st = c.status || {};
  const now = Date.now() / 1000;
  if(!st.total) return "none";
  if(st.nextReviewAt && st.nextReviewAt <= now) return "learning";
  if(st.tests > 0) return "fresh";
  return "main";
}

// 正在生成的概念：每 4 秒看一次，好了就自动打开
function pollConcept(cid, n){
  n = n || 0;
  if(n > 40) return;
  setTimeout(async () => {
    try{
      const d = await (await fetch("/api/concept/" + encodeURIComponent(cid))).json();
      const c = d.concept || {}, tp = d.topic || {};
      if(!c.generating && !tp.generating && tp.spec){ openConcept(cid); return; }
    }catch(e){}
    pollConcept(cid, n + 1);
  }, 4000);
}

export async function openConcept(cid){
  const d = await (await fetch("/api/concept/" + encodeURIComponent(cid))).json();
  const c = d.concept || {};
  const tp = d.topic || {};
  const hasContent = !!(c.topicId && tp.spec);
  if(c.generating || (tp && tp.generating)){
    renderPanel(c.name || "生成中", "这一节还在生成，完成后会自动打开",
      '<div class="hintline">正在生成这一节，大约还要几十秒。页面会自动刷新，不用一直等在这里。</div>');
    pollConcept(cid);
    return;
  }
  if(c.topicId && !tp.spec){
    // 内容被删了，卡还留着：给两个出口，别让它变成点开就 404 的死框
    openModal("这张卡的内容不见了",
      '<div class="ref">《' + esc(c.name || "") + '》指向的内容已经不在了。</div>'
      + '<div class="placeholder-note" style="margin-top:10px">可以重新生成，也可以把这张卡删掉。</div>', "");
    setFooter([
      ["删掉这张卡", async () => {
        await fetch("/api/concept/delete", {method: "POST",
          headers: {"Content-Type": "application/json"}, body: JSON.stringify({id: cid})});
        closeModal(); renderHome();
      }],
      ["重新生成", () => {
        closeModal();
        const q = $("#q"); if(q) q.value = c.name || "";
        ask();
      }]
    ]);
    return;
  }
  if(hasContent){ return open(c.topicId); }
  openModal("这张卡还没有内容",
    '<div class="ref">概念：' + esc(c.name || "") + '</div>'
    + '<div class="placeholder-note" style="margin-top:10px">它的图还没生成。可以把它当成一个待填的坑，也可以先删掉。</div>', "");
  setFooter([["知道了", closeModal]]);
}

export function mapSvg(cs){
  const ids = new Set(cs.map(c => c.id));
  const spec = {
    nodes: cs.map(c => ({id: c.id, label: c.name || "未命名", plain: c.oneLine || ""})),
    edges: cs.flatMap(c => (c.links || []).filter(l => ids.has(l.to))
             .map(l => ({from: c.id, to: l.to,
                         label: l.type === "prereq" ? "前置" : l.type === "part_of" ? "包含" : "相关"}))),
    steps: []
  };
  const {pos, W, H} = layout(spec);
  // 按内容裁剪画布：节点少时不要留一大片空白
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  Object.values(pos).forEach(p => {
    x0 = Math.min(x0, p.cx - p.w / 2); y0 = Math.min(y0, p.cy - p.h / 2);
    x1 = Math.max(x1, p.cx + p.w / 2); y1 = Math.max(y1, p.cy + p.h / 2);
  });
  const pad2 = 40;
  const vx = Math.max(0, x0 - pad2), vy = Math.max(0, y0 - pad2);
  const vw = Math.min(W - vx, (x1 - x0) + pad2 * 2), vh = Math.min(H - vy, (y1 - y0) + pad2 * 2);
  const out = [];
  const drawW = "100%";
  out.push('<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" style="max-width:100%;height:auto" xmlns="http://www.w3.org/2000/svg">');
  out.push('<defs><marker id="mArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#b9b2a6"/></marker></defs>');
  spec.edges.forEach(e => {
    const a = pos[e.from], b = pos[e.to];
    if(!a || !b) return;
    const p1 = anchor(a, b.cx, b.cy), p2 = anchor(b, a.cx, a.cy);
    out.push('<line x1="' + p1[0].toFixed(1) + '" y1="' + p1[1].toFixed(1) +
             '" x2="' + p2[0].toFixed(1) + '" y2="' + p2[1].toFixed(1) +
             '" stroke="#d8d2c6" stroke-width="1.4" marker-end="url(#mArrow)"/>');
  });
  cs.forEach(c => {
    const p = pos[c.id]; if(!p) return;
    const tone = TONE[conceptTone(c)] || TONE.none;
    const x = p.cx - p.w / 2, y = p.cy - p.h / 2;
    out.push('<g data-concept="' + esc(c.id) + '" style="cursor:pointer">');
    out.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + p.w + '" height="' + p.h +
             '" rx="10" fill="' + tone.fill + '" stroke="' + tone.stroke + '" stroke-width="1.6"/>');
    out.push('<text x="' + p.cx.toFixed(1) + '" y="' + (p.h > 50 ? p.cy - 4 : p.cy + 5).toFixed(1) +
             '" text-anchor="middle" font-size="12" font-weight="600" fill="' + tone.ink + '">' + esc(c.name || "") + '</text>');
    if(c.oneLine && p.h > 50){
      out.push('<text x="' + p.cx.toFixed(1) + '" y="' + (p.cy + 14).toFixed(1) +
               '" text-anchor="middle" font-size="9.5" fill="' + tone.ink + '" opacity="0.75">' +
               esc(String(c.oneLine).length > 18 ? String(c.oneLine).slice(0, 18) + "…" : String(c.oneLine)) + '</text>');
    }
    out.push('</g>');
  });
  out.push('</svg>');
  return out.join("");
}

export async function renderHome(){
  if(S.cur) return;
  const box = $("#canvas");
  document.body.classList.remove("panel", "course", "focus");
  document.body.classList.add("home");
  document.body.classList.remove("topic", "panel");
  const b0 = $("#qbadge"); if(b0){ b0.style.display = "none"; b0.textContent = ""; }
  const s0 = $("#sysline"); if(s0) s0.innerHTML = "";
  const l0 = $("#loopbar"); if(l0){ l0.style.display = "none"; l0.innerHTML = ""; }
  const n0 = document.querySelector(".nav"); if(n0) n0.style.display = "";
  const nav1 = document.querySelector(".nav"); if(nav1) nav1.style.display = "";
  const tb = $("#tabs"); if(tb) tb.style.display = "none";
  $("#title").textContent = "今天从哪里开始";
  $("#summary").textContent = "一个概念一张卡，卡与卡连成体系。";
  const bb = $("#backBtn"); if(bb) bb.style.display = "none";
  box.innerHTML = '<div class="empty">正在看看地图…</div>';

  let due = [], courses = [], stats = {}, cs = [];
  try{
    const [d1, d2, d3, d4] = await Promise.all([
      fetch("/api/due").then(r => r.json()).catch(() => ({})),
      fetch("/api/courses").then(r => r.json()).catch(() => ({})),
      fetch("/api/stats").then(r => r.json()).catch(() => ({})),
      fetch("/api/concepts").then(r => r.json()).catch(() => ({}))
    ]);
    due = d1.due || []; courses = d2.courses || []; stats = d3 || {}; cs = d4.concepts || [];
  }catch(e){}

  const openDoubts = (stats.doubts && stats.doubts.open) || 0;
  const dueOne = due[0] || cs.find(c => (c.status || {}).nextReviewAt && c.status.nextReviewAt <= Date.now() / 1000);

  let next = null;
  if(dueOne){
    next = {k: "复习", text: "《" + (dueOne.name || dueOne.title || dueOne.question || "") + "》到期了",
            label: "开始复习", run: () => dueOne.topicId ? startQuiz(dueOne.topicId) : openConcept(dueOne.id)};
  }else if(openDoubts){
    next = {k: "疑点", text: openDoubts + " 个问题还悬着", label: "去处理", run: () => showDoubts()};
  }

  const hero = `<div class="hero">
       <div class="h1">今天学点什么</div>
       <div class="hsub">问一句，它边讲边画一张图，然后把这张图挂到你的地图上。</div>
       <div class="askbar">
         <input id="homeQ" placeholder="例如：为什么加盐会让水沸得更慢？" autocomplete="off">
         <button class="btn primary" id="homeGo">开始</button>
       </div>
     </div>`;

  const nextbar = next
    ? `<div class="nextbar"><span class="nk">下一步 · ${esc(next.k)}</span>
         <span class="nt">${esc(next.text)}</span>
         <button class="btn" id="nextGo">${esc(next.label)}</button></div>`
    : "";

  const body = cs.length
    ? `<div class="maphead"><b>${cs.length}</b> 个概念 · 点击展开</div><div class="mapwrap">${mapSvg(cs)}</div>`
    : `<div class="mapempty">
         <div class="me-t">地图还是空的</div>
         <div class="me-d">写下第一个问题，它会变成这张图上的第一个框。之后的每个问题，都可以挂到它旁边。</div>
         <div class="me-chips">
           <button class="mechip" data-example="为什么冰是滑的">为什么冰是滑的</button>
           <button class="mechip" data-example="什么是熵">什么是熵</button>
           <button class="mechip" data-example="TCP 三次握手为什么是三次">TCP 三次握手</button>
         </div>
       </div>`;

  const meta = `<div class="hmeta">
       <span><b>${cs.length}</b> 个概念</span>
       <span><b>${due.length}</b> 篇到期</span>
       <span><b>${openDoubts}</b> 个疑点</span>
       <span><b>${stats.topics || 0}</b> 篇内容</span>
     </div>`;

  box.innerHTML = hero + nextbar + body + meta;

  const q = box.querySelector("#homeQ");
  const go = () => {
    const v = ((q && q.value) || "").trim();
    if(!v){ if(q) q.focus(); return; }
    $("#q").value = v;
    ask();
  };
  if(q) q.addEventListener("keydown", e => { if(e.key === "Enter"){ e.preventDefault(); go(); } });
  const gb = box.querySelector("#homeGo"); if(gb) gb.onclick = go;
  box.querySelectorAll(".mechip").forEach(c => c.onclick = () => {
    if(q){ q.value = c.dataset.example; q.focus(); }
  });
  const nb = box.querySelector("#nextGo"); if(nb && next) nb.onclick = next.run;
  box.querySelectorAll("[data-concept]").forEach(el => {
    el.onclick = () => openConcept(el.getAttribute("data-concept"));
  });
}

// 全局忙态：任何把 #go 禁掉的流程都会点亮顶部细线
new MutationObserver(() => {
  document.body.classList.toggle("loading", !!($("#go") && $("#go").disabled));
}).observe($("#go"), {attributes: true, attributeFilter: ["disabled"]});

$("#courseBack").onclick = () => {
  document.body.classList.remove("course");
  S.courseCur = null; S.cur = null;
  $("#prev").style.display = ""; $("#next").style.display = "";
  $("#title").textContent = "还没有内容";
  $("#summary").textContent = "在左边写一个问题，按「画给我看」。";
  $("#q").placeholder = "想弄懂什么？例如：为什么天空是蓝的";
  $("#go").textContent = "画给我看";
  $("#excap").textContent = "讲解";
  $("#exbody").innerHTML = '<span class="placeholder-note">选一个话题，这里会显示每一页的详细讲解。</span>';
  $("#expoints").innerHTML = ""; $("#dots").innerHTML = ""; $("#turns").innerHTML = "";
  clearFu();
  syncPanels();
  renderLoop(); renderHome(); loadList();
};

// ---------------- 主题 ----------------
export async function loadCmdTopics(){
  try{
    const d = await (await fetch("/api/topics")).json();
    S.cmdk.topics = d.topics || [];
  }catch(e){ S.cmdk.topics = []; }
}

export function cmdkBuild(q){
  const kw = (q || "").trim().toLowerCase();
  const acts = [
    {k:"动作", label:"提一个新问题", sub:"聚焦左侧输入框", run: () => { closeCmdk(); $("#q").focus(); }},
    {k:"动作", label:"打开体系", sub:"概念地图", run: () => { closeCmdk(); showCourses(); }},
    {k:"动作", label:"打开笔记", sub:"Markdown 导出", run: () => { closeCmdk(); showNotes(); }},
    {k:"动作", label:"打开看板", sub:"进度与复习", run: () => { closeCmdk(); showStats(); }},
    {k:"动作", label:"切换深浅色", sub:"外观", run: () => { closeCmdk(); $("#themeBtn").click(); }}
  ];
  const tops = S.cmdk.topics.map(t => ({
    k:"话题", label: t.title || t.question, sub: (t.steps || 0) + " 页",
    id: t.id, run: () => { closeCmdk(); open(t.id); }
  }));
  const all = tops.concat(acts);
  if(!kw) return all.slice(0, 14);
  return all.filter(x => (x.label + " " + (x.sub || "")).toLowerCase().includes(kw)).slice(0, 14);
}

export function cmdkRender(){
  const list = $("#cmdkList");
  const items = S.cmdk.items;
  if(!items.length){ list.innerHTML = '<div class="cmdk-empty">没有匹配项</div>'; return; }
  list.innerHTML = items.map((x, i) =>
    `<div class="cmdk-i ${i === S.cmdk.sel ? "on" : ""}" data-i="${i}">
       <span class="k">${x.k}</span><span>${esc(x.label)}</span>
       <span class="sub">${esc(x.sub || "")}</span></div>`).join("");
  list.querySelectorAll(".cmdk-i").forEach(el => {
    const i = +el.dataset.i;
    el.onmouseenter = () => { S.cmdk.sel = i; cmdkRender(); };
    el.onclick = () => items[i].run();
  });
}

export async function openCmdk(){
  $("#cmdk").classList.add("on");
  $("#cmdk").setAttribute("aria-hidden", "false");
  $("#cmdkInput").value = "";
  S.cmdk.sel = 0;
  if(!S.cmdk.topics.length) await loadCmdTopics();
  S.cmdk.items = cmdkBuild("");
  cmdkRender();
  $("#cmdkInput").focus();
}
export function closeCmdk(){
  $("#cmdk").classList.remove("on");
  $("#cmdk").setAttribute("aria-hidden", "true");
}

$("#cmdBtn").onclick = openCmdk;
$("#cmdk").onclick = e => { if(e.target.id === "cmdk") closeCmdk(); };
$("#cmdkInput").addEventListener("input", e => {
  S.cmdk.items = cmdkBuild(e.target.value);
  S.cmdk.sel = 0;
  cmdkRender();
});
$("#cmdkInput").addEventListener("keydown", e => {
  if(e.key === "Escape"){ closeCmdk(); return; }
  if(e.key === "ArrowDown"){ e.preventDefault(); S.cmdk.sel = Math.min(S.cmdk.items.length - 1, S.cmdk.sel + 1); cmdkRender(); }
  if(e.key === "ArrowUp"){ e.preventDefault(); S.cmdk.sel = Math.max(0, S.cmdk.sel - 1); cmdkRender(); }
  if(e.key === "Enter"){
    e.preventDefault();
    const it = S.cmdk.items[S.cmdk.sel];
    if(it) it.run();
  }
});

export async function showBackups(){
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

export async function showTrash(){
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
