// core.js · 基础件：DOM 选择器、转义、弹窗
export const $ = s => document.querySelector(s);

export function esc(s){
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}

export function openModal(title, bodyHTML, footHTML){
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = bodyHTML;
  $("#modalFoot").innerHTML = footHTML || "";
  $("#modal").classList.add("on");
}

export function closeModal(){ $("#modal").classList.remove("on"); }

// 统一的 JSON 请求
export async function apiGet(path){
  const r = await fetch(path);
  return r.json();
}
export async function apiPost(path, body){
  const r = await fetch(path, {method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body || {})});
  return r.json();
}
