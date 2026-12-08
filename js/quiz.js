// quiz.js · 自测与排期
import { $, closeModal, esc, openModal } from "./core.js";
import { S } from "./state.js";
import { fmtNext, renderLoop } from "./render.js";
import { loadDue, renderHome } from "./views.js";

export async function startQuiz(topicId){
  const id = topicId || (S.cur && S.cur.id);
  if(!id) return;
  const rec = await (await fetch("/api/topic/" + id)).json();
  const quiz = (rec.spec && rec.spec.quiz) || [];
  if(!quiz.length){
    openModal("自测", '<div class="placeholder-note">这条没有自测题。点「补详解」可以补上，或重新画一条。</div>', "");
    return;
  }
  S.quiz = {id: id, quiz: quiz, i: 0, done: false};
  renderQuiz();
}

export function renderQuiz(){
  const q = S.quiz.quiz[S.quiz.i];
  S.quiz.done = false;
  openModal("自测 · 第 " + (S.quiz.i + 1) + " / " + S.quiz.quiz.length + " 题",
    '<div class="qblock">' + esc(q.q) + '</div>'
    + '<textarea class="answer" id="qa" placeholder="先自己答。想不起来也写下想到的——这比直接看答案有用。"></textarea>'
    + '<div id="refBox"></div>',
    '<button class="btn primary" id="showRef">交卷看评价</button>');
  const ta = $("#qa"); if(ta) ta.focus();
  $("#showRef").onclick = submitAnswer;
}

// 复盘或改期之后重新读一次当前话题：闭环条的「测 / 复」与到期列表要立刻反映服务端状态
export async function refreshCur(){
  if(!S.cur || S.cur.isCourse) return;
  const id = S.cur.id;
  try{
    const r = await (await fetch("/api/topic/" + encodeURIComponent(id))).json();
    if(S.cur && S.cur.id === id){
      Object.assign(S.cur, r);
      renderLoop();
    }
  }catch(e){}
  loadDue();
}

export async function submitAnswer(){
  if(!S.quiz || S.quiz.done) return;
  S.quiz.done = true;
  const q = S.quiz.quiz[S.quiz.i];
  const answer = $("#qa") ? $("#qa").value : "";
  const btn = $("#showRef");
  btn.disabled = true; btn.textContent = "评分中…";
  $("#refBox").innerHTML = '<div class="placeholder-note">模型正在对照参考答案判分，通常 3–8 秒。</div>';

  let d = null;
  try{
    const r = await fetch("/api/review", {method:"POST", headers:{"Content-Type":"application/json"},
      body: JSON.stringify({id: S.quiz.id, qIndex: S.quiz.i, answer: answer})});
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

export function setFooter(items){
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

export function offerSelfScore(q, answer){
  setFooter([["1 没想起来", () => sendSelfScore(1, answer)],
             ["2 有卡顿", () => sendSelfScore(2, answer)],
             ["3 顺畅", () => sendSelfScore(3, answer)]]);
}

export async function sendSelfScore(score, answer){
  await fetch("/api/review", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify({id: S.quiz.id, qIndex: S.quiz.i, answer: answer, selfScore: score})});
  await refreshCur();
  nextQuestion();
}

export async function nextQuestion(){
  S.quiz.i++;
  if(S.quiz.i < S.quiz.quiz.length){ renderQuiz(); return; }
  const r = await (await fetch("/api/topic/" + S.quiz.id)).json();
  if(S.cur && S.cur.id === S.quiz.id){ Object.assign(S.cur, r); renderLoop(); }
  const when = r.nextReviewAt ? new Date(r.nextReviewAt * 1000).toLocaleString("zh-CN") : "—";
  openModal("这一轮复盘完成",
    '<div class="ref">共 ' + S.quiz.quiz.length + ' 题。系统建议下次：<b>' + when + '</b>'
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
  if(!S.cur) renderHome();
}

// ---------- 质量核查 ----------

export async function setSchedule(days, isoDate, btn){
  if(!S.quiz) return;
  const body = days != null ? {id: S.quiz.id, days: days} : {id: S.quiz.id, at: isoDate};
  const r = await fetch("/api/schedule", {method:"POST", headers:{"Content-Type":"application/json"},
    body: JSON.stringify(body)});
  const d = await r.json();
  const msg = $("#schedMsg");
  if(d.ok){
    const when = new Date(d.nextReviewAt * 1000).toLocaleString("zh-CN");
    if(msg) msg.textContent = "已改为：" + when + "（" + d.intervalDays + " 天后）";
    loadDue();
    if(S.cur && S.quiz && S.cur.id === S.quiz.id){
      S.cur.nextReviewAt = d.nextReviewAt;
      S.cur.intervalDays = d.intervalDays;
      renderLoop();
    }
  }else if(msg){
    msg.textContent = d.error || "设置失败";
  }
}

// ---------- 设置 ----------
export function openReschedule(){
  if(!S.cur) return;
  openModal("复习安排",
    `<div class="ref">现在：${esc(fmtNext(S.cur.nextReviewAt))}</div>
     <div class="q" style="margin-top:10px">自测之后系统会按表现自动排。想手动指定就点下面：</div>`,
    `<button class="btn" data-d="1">明天</button>
     <button class="btn" data-d="3">3 天后</button>
     <button class="btn" data-d="7">一周后</button>`);
  document.querySelectorAll("#modalFoot [data-d]").forEach(b => {
    b.onclick = () => setSchedule(+b.dataset.d, null, b);
  });
}

