// tour.js · 使用向导
import { $, esc } from "./core.js";

// ---------------- 使用向导 ----------------
const TOUR = [
  {t:"左边是导航", d:"图=地图，库=概念列表，系=体系，复=复习，⋯=设置。任何时候点「图」都回得到地图。", s:".rail"},
  {t:"从这里开始", d:"地图顶部的输入框，写一个你想弄懂的问题，按回车。它会先问一两句再开始画。", s:".hero"},
  {t:"这是你的知识地图", d:"每个框是一个概念，线是前置或包含关系。灰色是还没内容，蓝色是测过，橙色是到期了。", s:".mapwrap"},
  {t:"点开一张卡", d:"上面是图，右边是讲解，中间两个标签切换。左上角的「← 地图」随时回来。", s:".tabs"},
  {t:"复习在「复」里", d:"到期的概念排在前面，点一下就能重测。没到期的列在后面，不会打扰你。", s:'.railb[data-view="due"]'},
  {t:"体系在「系」里", d:"输入一个领域，它会拆成概念地图；点没学过的节点，现生成那一节。", s:'.railb[data-view="courses"]'}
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
