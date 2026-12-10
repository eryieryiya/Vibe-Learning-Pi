// topic.js · 话题：生成、编辑、导出
import { $, closeModal, esc, openModal } from "./core.js";
import { S } from "./state.js";
import { MASTERY_TXT, refreshDoubtBadge, render, renderDetailMd, renderLoop, renderSysline, svgMarkup, syncPanels } from "./render.js";
import { applyQuality, loadList, renderHome } from "./views.js";

export async function svgToPng(scale){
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

export async function exportLongPng(){
  if(!S.cur) return;
  const keepStep = S.step, keepAll = S.allMode;
  const shots = [];
  try{
    for(let i = 0; i < S.cur.spec.steps.length; i++){
      S.step = i; S.allMode = false; render();
      const svg = document.querySelector("#canvas svg");
      if(!svg) continue;
      const vb = svg.viewBox.baseVal;
      shots.push({markup: new XMLSerializer().serializeToString(svg),
                  w: vb.width, h: vb.height,
                  cap: S.cur.spec.steps[i].caption || ("第 " + (i + 1) + " 页")});
    }
  }finally{
    S.step = keepStep; S.allMode = keepAll; render();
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
  ctx.fillText(S.cur.spec.title || S.cur.question || "", margin, 34);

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
  a.download = ((S.cur.spec.title || "vibe-pi").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40)) + "-全篇.png";
  document.body.appendChild(a); a.click(); a.remove();
}

export function fileName(ext){
  const base = ((S.cur && (S.cur.spec.title || S.cur.question)) || "vibe-pi")
    .replace(/[\/:*?"<>|]/g, "_").slice(0, 40);
  return base + "-" + (S.allMode ? "all" : "p" + (S.step + 1)) + "." + ext;
}

export function saveHref(href, name){
  const a = document.createElement("a");
  a.href = href; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}

export async function editStep(){
  if(!S.cur) return;
  const st = (S.cur.spec.steps || [])[S.step] || {};
  openModal("编辑第 " + (S.step + 1) + " 页正文",
    '<textarea class="answer" id="editTa" style="min-height:340px;font-family:ui-monospace,Consolas,monospace;font-size:13px">'
    + esc(st.detail || "") + '</textarea>'
    + '<div class="placeholder-note" style="margin-top:8px">支持 Markdown 与 <code>$公式$</code>。'
    + '保存后这一页记为「你手改过」，自动修订不再覆盖它。</div>',
    '<button class="btn primary" id="saveEdit">保存</button>');
  $("#saveEdit").onclick = async () => {
    const detail = $("#editTa").value;
    $("#saveEdit").disabled = true; $("#saveEdit").textContent = "保存中…";
    const r = await fetch("/api/edit", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: S.cur.id, index: S.step, detail: detail})});
    const d = await r.json();
    const keep = S.step;
    if(d.ok){ await open(S.cur.id); S.step = Math.min(keep, S.cur.spec.steps.length - 1); render(); $("#modal").classList.remove("on"); }
    else { $("#saveEdit").disabled = false; $("#saveEdit").textContent = "保存"; }
  };
}

export async function showEdits(){
  if(!S.cur) return;
  const d = await (await fetch("/api/edits/" + encodeURIComponent(S.cur.id))).json();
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

export function renderExplain(){
  if(!S.cur){ return; }
  const spec = S.cur.spec, cap = $("#excap"), body = $("#exbody"), pts = $("#expoints");
  if(S.allMode){
    cap.textContent = spec.summary || "全图";
    body.textContent = "这是完整结构。点「下一步」回到逐页讲解。";
    pts.innerHTML = "";
    return;
  }
  const st = (spec.steps || [])[S.step] || {};
  cap.textContent = st.caption || ("第 " + (S.step + 1) + " 页");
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

export async function showNote(){
  if(!S.cur) return;
  const r = await fetch("/api/note/" + encodeURIComponent(S.cur.id) + ".md");
  const txt = await r.text();
  openModal("笔记",
    '<pre class="md">' + esc(txt) + '</pre>',
    '<a class="btn" href="/api/note/' + encodeURIComponent(S.cur.id) + '.md" download>下载 .md</a>'
    + '<button class="btn" id="editNote">写下我的理解</button>');
  const eb = $("#editNote");
  if(eb) eb.onclick = editMyNote;
}

export async function editMyNote(){
  const rec = await (await fetch("/api/topic/" + S.cur.id)).json();
  openModal("我的理解",
    '<div class="placeholder-note" style="margin-bottom:8px">用自己的话复述一遍，会追加到笔记末尾。</div>'
    + '<textarea class="answer" id="myta" placeholder="例如：散射强度跟波长的四次方成反比，所以蓝光被散得最多……">'
    + esc(rec.myNote || "") + '</textarea>',
    '<button class="btn primary" id="saveNote">保存</button>');
  $("#saveNote").onclick = async () => {
    const text = $("#myta").value;
    const r = await fetch("/api/mynote", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: S.cur.id, text})});
    const d = await r.json();
    $("#modalBody").innerHTML = '<div class="ref">已保存（' + (d.length || 0) + " 字），会出现在笔记的「我的理解」一节。</div>";
    $("#modalFoot").innerHTML = '<button class="btn" id="backNote">看笔记</button>';
    $("#backNote").onclick = showNote;
  };
}


export function fuMsg(kind, text, actions, md){
  const log = $("#fuLog"); if(!log) return null;
  const el = document.createElement("div");
  el.className = "fu-msg " + kind;
  if(md && text) el.innerHTML = '<div class="md">' + renderDetailMd(text) + '</div>';
  else el.textContent = text || "";
  if(actions && actions.length){
    const box = document.createElement("div"); box.className = "acts";
    actions.forEach(a => {
      const b = document.createElement("button");
      b.className = "btn" + (a.primary ? " primary" : "");
      b.textContent = a.label;
      b.onclick = () => { box.remove(); a.fn(); };
      box.appendChild(b);
    });
    el.appendChild(box);
  }
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

export function clearFu(){ const log = $("#fuLog"); if(log) log.innerHTML = ""; }

// 追问窗只在有当前话题时可用：没有就明确说「先画一篇」
export async function followUp(q, mode){
  if(!S.cur){ $("#warn").textContent = "先画一篇，再追问。"; return; }
  S.busy = true; syncPanels();
  const btn = $("#fgo");
  if(btn){ btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 追问中…'; }
  fuMsg("q", q);
  try{
    const body = {question: q, topicId: S.cur.id};
    if(mode) body.mode = mode;
    const r = await fetch("/api/ask", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify(body)});
    const d = await r.json();
    if(d.kind === "patch"){
      S.cur.spec = d.spec; S.cur.turns = d.turns || []; S.cur.quality = d.quality || S.cur.quality;
      const firstNew = (d.info && d.info.addedSteps && d.info.addedSteps.length) ? d.info.addedSteps[0] : null;
      S.step = firstNew != null ? firstNew : Math.max(0, (S.cur.spec.steps || []).length - 1);
      S.allMode = false; S.turnFocus = d.turnId;
      render(); renderTurns(); applyQuality(S.cur.id, S.cur.quality);
      fuMsg("a", (d.note || "已在图上补充") +
        (d.info && d.info.warnings && d.info.warnings.length ? "｜" + d.info.warnings.join("；") : ""));
      loadList();
    }else if(d.kind === "chat"){
      fuMsg("a", d.answer || "", null, true);
      renderTurns();
    }else if(d.kind === "out_of_scope" || d.kind === "too_big"){
      const head = d.kind === "out_of_scope" ? "这一问超出当前这张图：" : "这一问要动的地方太多：";
      fuMsg("sys", head + (d.message || ""), [
        {label: "去左边画新的", primary: true, fn: () => {
          $("#q").value = q; $("#q").focus();
        }},
        {label: "就要文字回答", fn: () => followUp(q, "follow")}
      ]);
    }else{
      fuMsg("sys", d.message || "追问失败，再试一次");
    }
  }catch(e){
    fuMsg("sys", "连不上本地服务。");
  }finally{
    S.busy = false;
    if(btn){ btn.disabled = false; btn.textContent = "追问"; }
    syncPanels();
  }
}

export function renderTurns(){
  const box = $("#turns");
  if(!box) return;
  const turns = (S.cur && S.cur.turns) || [];
  if(!turns.length){ box.innerHTML = ""; return; }

  const LIMIT = 3;
  const showAll = window.__turnsAll === true;
  const list = showAll ? turns : turns.slice(0, LIMIT);

  box.innerHTML = `<div class="t-h"><span>追问记录</span><span class="n">${turns.length} 条 · 点一条只看它的改动</span></div>`
    + '<div class="tlist">'
    + list.map((t, i) => {
        const pages = (t.addedSteps || []).length;
        const when = t.at ? new Date((t.at || 0) * 1000).toLocaleDateString("zh-CN", {month:"numeric", day:"numeric"}) : "";
        return `<div class="turn ${S.turnFocus === t.id ? "on" : ""}" data-turn="${esc(t.id)}" title="${esc(t.q || "")}">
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
    S.turnFocus = (S.turnFocus === el.dataset.turn) ? null : el.dataset.turn;
    if(S.turnFocus){
      const t = (S.cur.turns || []).find(x => x.id === S.turnFocus);
      if(t && t.addedSteps && t.addedSteps.length){ S.step = t.addedSteps[0]; S.allMode = false; }
    }
    render(); renderTurns();
  });
  const more = $("#turnsMore");
  if(more) more.onclick = () => { window.__turnsAll = !showAll; renderTurns(); };
}

export function applyTheme(t){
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

export function setFocus(on){
  document.body.classList.toggle("focus", on);
  if(on && S.cur){
    S.allMode = true;      // 放大时先给全图，避免只看到一页
    render();
  }
}
$("#zoomBtn").onclick = () => setFocus(!document.body.classList.contains("focus"));
$("#focusExit").onclick = () => setFocus(false);

// ---------------- 删除与回收站 ----------------
export async function deleteTopic(id, title){
  if(!id) return;
  const ok = confirm("删除《" + (title || "这篇") + "》？\n会移到回收站，随时可以恢复。");
  if(!ok) return;
  const r = await fetch("/api/delete", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({id})});
  const j = await r.json();
  if(!j.ok){ alert(j.error || "删除失败"); return; }
  if(S.cur && S.cur.id === id){
    S.cur = null;
    $("#title").textContent = "今天从哪里开始";
    $("#summary").textContent = "有到期的就先复习，没有就在左侧提一个新问题。";
    $("#canvas").innerHTML = ""; $("#excap").textContent = "讲解"; $("#exbody").textContent = "";
    $("#expoints").innerHTML = ""; $("#turns").innerHTML = ""; $("#dots").innerHTML = "";
    $("#loopbar").innerHTML = ""; renderHome();
  }
  loadList();
}

// ---------------- 备份与恢复 ----------------
export async function detachFromCourse(){
  if(!S.cur || !S.cur.course) return;
  const r = await fetch("/api/course/link", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({courseId: S.cur.course.id, nodeId: S.cur.course.node, topicId: ""})});
  // 服务端只做挂载；移出改为直接改记录
  await fetch("/api/unlink", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({topicId: S.cur.id})});
  S.cur.course = null; delete S.cur.course;
  renderSysline();
}

export async function attachToCourse(){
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

export async function pickNode(cid){
  const d = await (await fetch("/api/course/" + encodeURIComponent(cid))).json();
  const course = d.course;
  const rows = (course.nodes || []).map(n => {
    const used = n.topicId && n.topicId !== (S.cur && S.cur.id);
    return `<div class="sys-row" data-nid="${esc(n.id)}" ${used ? 'style="opacity:.45;pointer-events:none"' : ""}>
      <span class="n">${esc(n.label)}</span>
      <span class="st">${MASTERY_TXT[n.mastery] || n.mastery}${used ? " · 已被占用" : ""}</span></div>`;
  }).join("");
  openModal("选择概念 · " + esc(course.title), rows, "");
  document.querySelectorAll(".sys-row[data-nid]").forEach(row => {
    row.onclick = async () => {
      await fetch("/api/course/link", {method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({courseId: cid, nodeId: row.dataset.nid, topicId: S.cur.id})});
      S.cur.course = {id: cid, node: row.dataset.nid, title: course.title};
      closeModal(); renderSysline(); loadList();
    };
  });
}


// ---------------- 改标题与标签 ----------------
export async function editMeta(){
  if(!S.cur || S.cur.isCourse) return;
  const tags = (S.cur.tags || (S.cur.spec && S.cur.spec.tags) || []).join(", ");
  openModal("话题信息",
    `<div class="meta-row"><span>标题</span><input id="metaTitle" value="${esc(S.cur.spec.title || "")}"></div>
     <div class="meta-row"><span>标签</span><input id="metaTags" value="${esc(tags)}" placeholder="逗号分隔，最多 6 个"></div>
     <div class="q" style="font-size:11.5px;margin-top:6px">标签用来分组与检索；改标题只影响显示，不动正文与结构。</div>`,
    '<button class="btn primary" id="saveMeta">保存</button>');
  $("#saveMeta").onclick = async () => {
    const title = $("#metaTitle").value.trim();
    const tg = $("#metaTags").value.split(/[,，\s]+/).filter(Boolean);
    const r = await fetch("/api/topic/meta", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: S.cur.id, title, tags: tg})});
    const j = await r.json();
    if(!j.ok){ alert(j.error || "保存失败"); return; }
    S.cur.spec.title = j.title; S.cur.tags = j.tags;
    $("#title").textContent = j.title;
    closeModal(); loadList();
  };
}

export async function open(id){
  const r = await fetch("/api/topic/" + encodeURIComponent(id));
  if(!r.ok) return;
  S.cur = await r.json(); S.step = 0; S.allMode = false;
  $("#title").textContent = S.cur.spec.title || S.cur.question;
  $("#summary").textContent = S.cur.spec.summary || S.cur.question;
  S.turnFocus = null;
  render(); renderTurns(); loadList();
  document.body.classList.remove("course");
  document.body.classList.remove("home");
  document.body.classList.add("topic");
  document.body.classList.remove("panel");
  const nav3 = document.querySelector(".nav"); if(nav3) nav3.style.display = "";
  document.body.classList.remove("focus");
  applyQuality(S.cur.id, S.cur.quality);
  renderLoop();
  const bb = $("#backBtn"); if(bb) bb.style.display = "inline-flex";
  const tb = $("#tabs"); if(tb) tb.style.display = "flex";
  document.body.dataset.tab = "graph";
  document.querySelectorAll("#tabs .tab").forEach((b, i) => b.classList.toggle("on", i === 0));
  refreshDoubtBadge();
  renderSysline();
  clearFu();
  syncPanels();
}

// 开讲前先问一两句：问题由模型针对这条提问现生成，用完即弃
async function clarifyThen(q){
  S.busy = true; syncPanels();
  let qs = [];
  try{
    const r = await fetch("/api/clarify", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({question: q})});
    const d = await r.json();
    qs = (d && d.questions) || [];
  }catch(e){}
  S.busy = false; syncPanels();
  if(!qs.length){ return ask({question: q, skip: true}); }
  openClarify(q, qs);
}

function openClarify(q, qs){
  const blocks = qs.map((item, i) =>
    '<div class="clq">'
    + '<div class="clt">' + esc(item.q) + '</div>'
    + ((item.options && item.options.length)
        ? '<div class="clopts">' + item.options.map(o =>
            '<button class="clchip" data-i="' + i + '" data-v="' + esc(o) + '">' + esc(o) + '</button>'
          ).join("") + '</div>'
        : '')
    + '<input class="clinput" data-i="' + i + '" placeholder="也可以自己写一句">'
    + '</div>').join("");
  openModal("开讲前，先确认一下",
    '<div class="ref" style="margin-bottom:12px">问题：' + esc(q) + '</div>' + blocks, "");
  const foot = $("#modalFoot"); foot.innerHTML = "";
  const skip = document.createElement("button");
  skip.className = "btn"; skip.textContent = "别问了，直接画";
  skip.onclick = () => { closeModal(); ask({question: q, skip: true}); };
  const go = document.createElement("button");
  go.className = "btn primary"; go.textContent = "开始画";
  go.onclick = () => {
    const answers = [];
    document.querySelectorAll("#modal .clq").forEach((el, i) => {
      const inp = el.querySelector(".clinput");
      const v = ((inp && inp.value) || "").trim();
      if(v) answers.push({q: qs[i].q, a: v});
    });
    closeModal();
    ask({question: q, answers: answers});
  };
  foot.appendChild(skip); foot.appendChild(go);
  document.querySelectorAll("#modal .clchip").forEach(c => c.onclick = () => {
    c.parentNode.querySelectorAll(".clchip").forEach(x => x.classList.remove("on"));
    c.classList.add("on");
    const inp = document.querySelector('#modal .clinput[data-i="' + c.dataset.i + '"]');
    if(inp) inp.value = c.dataset.v;
  });
}

export async function ask(opts){
  const q = String(((opts && opts.question) || ($("#q") && $("#q").value) || "")).trim();
  if(!q || S.busy) return;
  if(!(opts && (opts.answers || opts.skip))) { clarifyThen(q); return; }
  S.busy = true; syncPanels();
  const btn = $("#go");
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 画图中…';
  $("#warn").textContent = "要现想现画，通常 20-60 秒。";
  try{
    const r = await fetch("/api/ask", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({question: q, mode: "new", answers: (opts && opts.answers) || []})});
    const d = await r.json();
    if(d.error){ $("#warn").textContent = d.message || "失败了，再试一次"; return; }
    $("#warn").textContent = (d.warnings && d.warnings.length)
      ? "已自动修正：" + d.warnings.join("；") : `用时 ${d.elapsed}s · 已开新的一篇`;
    S.cur = d; S.step = 0; S.allMode = false; S.turnFocus = null;
    S.cur.turns = d.turns || [];
    $("#title").textContent = d.spec.title; $("#summary").textContent = d.spec.summary;
    $("#q").value = ""; clearFu();
    render(); renderTurns(); loadList();
    applyQuality(d.id, d.quality);
  } catch(e){
    $("#warn").textContent = "连不上本地服务，确认 server.py 还在跑。";
  } finally { S.busy = false; btn.disabled = false; btn.textContent = "画给我看"; syncPanels(); }
}
