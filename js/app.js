// app.js · 入口：事件绑定与初始化
import { $ } from "./core.js";
import { S } from "./state.js";
import { render, renderLoop, svgMarkup, syncPanels } from "./render.js";
import { ask, editStep, exportLongPng, fileName, followUp, saveHref, setFocus, svgToPng } from "./topic.js";
import { closeCmdk, loadList, openCmdk, renderHome } from "./views.js";
import { tourStart } from "./tour.js";
// app.js · 主程序（拆分第一阶段：基础件与向导已移出）


$("#go").onclick = () => ask();
$("#fgo").onclick = () => {
  const v = $("#fq").value.trim();
  if(!v || S.busy) return;
  $("#fq").value = "";
  followUp(v);
};
$("#fq").addEventListener("keydown", e => {
  if(e.key === "Enter" && !e.shiftKey){ e.preventDefault(); $("#fgo").click(); }
});
$("#q").addEventListener("keydown", e=>{ if(e.key==="Enter" && (e.metaKey||e.ctrlKey)) ask(); });
$("#prev").onclick = ()=>{ if(!S.cur) return; S.allMode=false; S.step = Math.max(0, S.step-1); render(); };
$("#next").onclick = ()=>{ if(!S.cur) return; S.allMode=false; S.step = Math.min(S.cur.spec.steps.length-1, S.step+1); render(); };
$("#all").onclick  = ()=>{ if(!S.cur) return; S.allMode = !S.allMode; render(); };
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
  if(!S.cur) return;
  const _ex = document.querySelector(".explain");
  if(_ex && _ex.scrollHeight > _ex.clientHeight + 20){
    if(e.key === "PageDown" || (e.key === "ArrowDown" && !S.cur)){
      e.preventDefault(); _ex.scrollBy({top: Math.round(_ex.clientHeight * .85), behavior: "smooth"}); return;
    }
    if(e.key === "PageUp" || (e.key === "ArrowUp" && !S.cur)){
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
    if(n < (S.cur.spec.steps || []).length){ S.allMode = false; S.step = n; render(); }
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
syncPanels();
try{ if(!localStorage.getItem("vibe-tour-done")) setTimeout(tourStart, 900); }catch(e){}
