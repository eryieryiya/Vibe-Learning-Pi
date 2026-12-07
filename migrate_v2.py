#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把已有话题迁到 v2：补 turns / node.origin / updatedAt / v，重建索引与笔记。
跑法：python migrate_v2.py
"""
import json
import os
import shutil
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import server as S

backup = os.path.join(S.ROOT, "topics.bak-%s" % time.strftime("%Y%m%d-%H%M%S"))
os.makedirs(backup, exist_ok=True)
n_ok = n_skip = n_bad = 0

for fn in sorted(os.listdir(S.TOPICS)):
    if not fn.endswith(".json"):
        continue
    src = os.path.join(S.TOPICS, fn)
    try:
        rec = json.load(open(src, encoding="utf-8"))
    except Exception:
        n_bad += 1
        continue
    shutil.copy2(src, os.path.join(backup, fn))

    changed = False
    if rec.get("v") != 2:
        rec["v"] = 2
        changed = True
    if not rec.get("updatedAt"):
        rec["updatedAt"] = rec.get("createdAt") or time.time()
        changed = True
    spec = rec.get("spec") or {}
    if not (rec.get("turns") or []):
        rec["turns"] = [{"id": "t1", "q": rec.get("question") or "", "at": rec.get("createdAt") or time.time(),
                         "kind": "initial",
                         "addedNodes": [], "addedSteps": list(range(len(spec.get("steps") or [])))}]
        changed = True
    first_turn = rec["turns"][0].get("id") or "t1"
    for node in spec.get("nodes") or []:
        if not node.get("origin"):
            node["origin"] = first_turn
            changed = True
    for st in spec.get("steps") or []:
        if not st.get("turn"):
            st["turn"] = first_turn
            changed = True
    if not rec["turns"][0].get("addedNodes"):
        rec["turns"][0]["addedNodes"] = [n.get("id") for n in spec.get("nodes") or []]
        changed = True
    if not isinstance(rec.get("edits"), list):
        rec["edits"] = []
        changed = True
    if not (rec.get("tags") or spec.get("tags")):
        rec["tags"] = spec.get("tags") or []
    if changed:
        S.atomic_write_json(src, rec)
        n_ok += 1
    else:
        n_skip += 1

print("迁移完成：改动 %d 条，无需改动 %d 条，坏文件 %d 条" % (n_ok, n_skip, n_bad))
print("备份在：%s" % backup)
print("笔记导出：%d 篇" % S.export_all_notes())
S.rebuild_notes_index(force=True)
print("索引已重建")
