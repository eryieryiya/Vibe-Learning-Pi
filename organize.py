#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""概念整理：把跨话题出现同一术语汇成概念卡，并检测定义冲突（冲突自动建疑点）。

用法：python organize.py [--dry]
由 daemon 每周日 04:00 自动调用；也可手动跑。
"""
import argparse
import json
import os
import re
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import server as S


def slug(text):
    t = re.sub(r"[\\/:*?\"<>|\s]+", "-", str(text).strip())
    return t[:40] or "未命名"


def norm(s):
    return re.sub(r"[\s，。、；：！？（）()「」《》\"']", "", str(s or ""))


def collect():
    """term -> {plains: [...], topics: [...], points: [...], tags: [...]}"""
    terms = {}
    for t in S.list_topics():
        rec = S.load_topic(t["id"])
        if not rec:
            continue
        spec = rec.get("spec") or {}
        title = spec.get("title") or rec.get("question") or ""
        for n in spec.get("nodes") or []:
            label = (n.get("label") or "").strip()
            if not label or len(label) < 2:
                continue
            e = terms.setdefault(label, {"plains": [], "topics": [], "points": [], "tags": set(), "pages": []})
            if n.get("plain"):
                e["plains"].append((n["plain"].strip(), title, t["id"]))
            e["topics"].append(title)
            for st in spec.get("steps") or []:
                for p in st.get("points") or []:
                    if label in p and p not in e["points"]:
                        e["points"].append(p)
    return terms


def build_cards(terms, dry=False):
    outdir = os.path.join((os.environ.get("VIBE_PI_HOME") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")), "notes", "concepts")
    os.makedirs(outdir, exist_ok=True)
    made, conflicts = 0, 0
    lines = []

    for label, e in sorted(terms.items(), key=lambda kv: -len(kv[1]["topics"])):
        if len(e["topics"]) < 1:
            continue
        plains = []
        for p, title, tid in e["plains"]:
            if p and p not in [x[0] for x in plains]:
                plains.append((p, title, tid))

        # 冲突：同一术语给出两个明显不同的解释（去掉标点后既不是前缀也不互相包含）
        conflict = None
        for i in range(len(plains)):
            for j in range(i + 1, len(plains)):
                a, b = norm(plains[i][0]), norm(plains[j][0])
                if not a or not b:
                    continue
                if a == b or a in b or b in a:
                    continue
                if len(a) >= 4 and len(b) >= 4:
                    conflict = (plains[i], plains[j])
                    break
            if conflict:
                break

        body = ["---", "term: %s" % label, "updated: %s" % time.strftime("%Y-%m-%d"), "---", "",
                "# %s" % label, ""]
        if plains:
            body.append("> %s" % plains[0][0])
            body.append("")
        body.append("## 出现在")
        for title in dict.fromkeys(e["topics"]):
            body.append("- 《%s》" % title)
        if e["points"]:
            body += ["", "## 易错点"]
            body += ["- %s" % p for p in e["points"][:6]]
        if len(plains) > 1:
            body += ["", "## 各篇的说法"]
            for p, title, _ in plains:
                body.append("- 《%s》：%s" % (title, p))
        if conflict:
            body += ["", "## ⚠ 定义不一致", "",
                     "- 甲：《%s》说「%s」" % (conflict[0][1], conflict[0][0]),
                     "- 乙：《%s》说「%s」" % (conflict[1][1], conflict[1][0]),
                     "", "已记为疑点，待确认哪种说法适用于哪个语境。"]
            conflicts += 1

        text = "\n".join(body) + "\n"
        fp = os.path.join(outdir, slug(label) + ".md")
        if not dry:
            with open(fp, "w", encoding="utf-8") as f:
                f.write(text)
        made += 1
        lines.append("- [[%s]] — %d 篇%s" % (label, len(set(e["topics"])), "，⚠ 定义不一致" if conflict else ""))

        if conflict and not dry:
            for p, title, tid in conflict:
                try:
                    S.add_doubt(tid, "整理发现「%s」在不同的两篇里说法不一致：%s / %s"
                                % (label, conflict[0][0][:40], conflict[1][0][:40]),
                                source="organize")
                except Exception as ex:
                    sys.stderr.write("[organize-doubt] %s\n" % ex)

    idx = os.path.join((os.environ.get("VIBE_PI_HOME") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")), "notes", "CONCEPTS.md")
    if not dry and lines:
        with open(idx, "w", encoding="utf-8") as f:
            f.write("# 概念索引\n\n更新：%s\n\n%s\n" % (time.strftime("%Y-%m-%d %H:%M"), "\n".join(lines)))
    return made, conflicts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry", action="store_true")
    args = ap.parse_args()
    terms = collect()
    made, conflicts = build_cards(terms, args.dry)
    multi = len([1 for e in terms.values() if len(set(e["topics"])) > 1])
    print("术语 %d 个（跨篇 %d 个）· 概念卡 %d 张 · 定义冲突 %d 处%s"
          % (len(terms), multi, made, conflicts, "（试运行）" if args.dry else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
