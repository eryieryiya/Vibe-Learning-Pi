// tour.js · 使用向导
import { $, esc } from "./core.js";

// ---------------- 使用向导 ----------------
const TOUR = [
  {t:"先问一句", d:"左上角写你想弄懂的问题，按「画给我看」。20 到 60 秒后出图与逐页讲解。", s:"#q"},
  {t:"这里是一张结构图", d:"每个方框是一个概念，箭头是「谁导致谁」。分层从左往右读，一页只讲一个变化。", s:".stage"},
  {t:"正文在这里", d:"右侧（窄屏在下方）是这一页的详细讲解，带要点与易错点。看完点「下一步」翻页。", s:".explain"},
  {t:"不懂就追问", d:"右下角「追问」窗里接着问，只对当前这篇：图只增不改，只有文字回答时也不会污染图。", s:"#fuPanel"},
  {t:"先答，再看评价", d:"点「自测」，自己写完再交卷，模型按机制评分，漏了什么会指出来。", s:"#quizBtn"},
  {t:"把没解决的记下来", d:"「疑点」把拿不准的地方存成待办，解决时必须写结论。它挡住「已掌握」。", s:"#doubtBtn"},
  {t:"体系决定先学什么", d:"顶栏「体系」建一门课，得到概念依赖图，点未学节点直接生成讲解。", s:"#courseBtn"},
  {t:"按期回来看", d:"顶部五步条显示当前进度，点「复」可以改复习时间。到期的会主动提醒你。", s:"#loopbar"}
];

let tourIdx = 0;

function tourStart(){
  tourIdx = 0;
  if(!document.querySelector(".tour-mask")){
    const m = document.createElement("div");
    m.className = "tour-mask";
    m.id = "tourMask";
    m.innerHTML = '<div class="tour-hole" id="tourHole"></div><div class="tour-tip" id="tourTip"></div>';
    document.body.appendChild(m);
  }
  $("#tourMask").classList.add("on");
  tourStep();
}

function tourStop(done){
  const m = $("#tourMask");
  if(m) m.classList.remove("on");
  if(done){ try{ localStorage.setItem("vibe-tour-done", "1"); }catch(e){} }
}

function tourStep(){
  const step = TOUR[tourIdx];
  const el = document.querySelector(step.s);
  const hole = $("#tourHole"), tip = $("#tourTip");
  let box = {left: 20, top: 80, width: 320, height: 120};
  if(el){
    const r = el.getBoundingClientRect();
    box = {left: Math.max(8, r.left - 8), top: Math.max(8, r.top - 8),
           width: Math.min(window.innerWidth - 16, r.width + 16), height: r.height + 16};
    el.scrollIntoView({block: "center", behavior: "smooth"});
  }
  hole.style.left = box.left + "px"; hole.style.top = box.top + "px";
  hole.style.width = box.width + "px"; hole.style.height = box.height + "px";

  let top = box.top + box.height + 14;
  let left = Math.min(box.left, window.innerWidth - 350);
  if(top + 170 > window.innerHeight) top = Math.max(20, box.top - 176);
  tip.style.top = top + "px";
  tip.style.left = Math.max(16, left) + "px";
  tip.innerHTML = `<div class="k">第 ${tourIdx + 1} / ${TOUR.length} 步</div>
    <h4>${esc(step.t)}</h4><p>${esc(step.d)}</p>
    <div class="acts">
      <div class="tour-dots">${TOUR.map((_, i) => `<i class="${i === tourIdx ? "on" : ""}"></i>`).join("")}</div>
      ${tourIdx > 0 ? '<button class="btn" id="tourPrev">上一步</button>' : ""}
      <button class="btn primary" id="tourNext">${tourIdx === TOUR.length - 1 ? "开始用" : "下一步"}</button>
      <button class="skip" id="tourSkip">跳过</button>
    </div>`;
  $("#tourNext").onclick = () => {
    if(tourIdx >= TOUR.length - 1){ tourStop(true); return; }
    tourIdx++; tourStep();
  };
  if($("#tourPrev")) $("#tourPrev").onclick = () => { tourIdx = Math.max(0, tourIdx - 1); tourStep(); };
  $("#tourSkip").onclick = () => tourStop(true);
}

$("#tourBtn").onclick = tourStart;
window.addEventListener("resize", () => {
  const m = $("#tourMask");
  if(m && m.classList.contains("on")) tourStep();
});

export { tourStart, tourStop };
