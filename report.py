#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""周报 + 桌面通知。"""
import os
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))

# ---------------- 桌面通知 ----------------
PS = r'''
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = [System.Drawing.SystemIcons]::Information
$n.BalloonTipTitle = $args[0]
$n.BalloonTipText  = $args[1]
$n.Visible = $true
$n.ShowBalloonTip(8000)
Start-Sleep -Seconds 6
$n.Dispose()
'''


def notify(title, text):
    """Windows 气泡通知。失败就返回 False，不抛异常。"""
    try:
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_notify.ps1")
        if not os.path.exists(script):
            with open(script, "w", encoding="utf-8") as f:
                f.write(PS)
        subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass",
                        "-File", script, title[:64], text[:240]],
                       timeout=20, check=False,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except Exception:
        return False


# ---------------- 周报 ----------------
def weekly_report():
    import server as S
    import time

    now = time.time()
    week_ago = now - 7 * 86400
    topics = []
    for t in S.list_topics():
        rec = S.load_topic(t["id"])
        if rec:
            topics.append(rec)

    new_n = len([r for r in topics if (r.get("createdAt") or 0) >= week_ago])
    reviews = [r for rec in topics for r in (rec.get("reviews") or []) if (r.get("at") or 0) >= week_ago]
    avg = round(sum(x.get("finalScore") or 0 for x in reviews) / len(reviews), 2) if reviews else 0
    due = [r for r in topics if (r.get("nextReviewAt") or 0) <= now]
    doubts = S.collect_doubts()
    open_d = [d for d in doubts if d.get("status") in ("open", "investigating")]
    stale = [d for d in open_d if d.get("stale")]

    weak = []
    for rec in topics:
        rs = rec.get("reviews") or []
        if rs and (rs[-1].get("finalScore") or 0) <= 1:
            weak.append((rec.get("spec") or {}).get("title") or rec.get("question"))

    lines = ["# 周报 · " + time.strftime("%Y-%m-%d", time.localtime(now)), "",
             "统计窗口：最近 7 天", "",
             "## 这周做了什么", "",
             "- 新学 %d 篇，累计 %d 篇" % (new_n, len(topics)),
             "- 答题 %d 次%s" % (len(reviews), ("，平均 %.1f 分" % avg) if reviews else ""),
             "- 产生疑点 %d 条，已解决 %d 条" % (len(doubts), len(doubts) - len(open_d)), ""]

    lines += ["## 还欠着的", ""]
    lines.append("- 到期没复习：%d 篇" % len(due))
    for r in due[:5]:
        lines.append("  - 《%s》" % ((r.get("spec") or {}).get("title") or r.get("question")))
    lines.append("- 未决疑点：%d 条%s" % (len(open_d), ("（其中 %d 条超 14 天）" % len(stale)) if stale else ""))
    for d in open_d[:5]:
        lines.append("  - %s（来自%s）" % (d.get("text", "")[:40],
                                          {"model": "模型自述", "critic": "核查", "quiz": "自测",
                                           "user": "你", "organize": "整理"}.get(d.get("source"), d.get("source"))))
    lines.append("")

    if weak:
        lines += ["## 该回头补的", ""] + ["- 《%s》" % w for w in weak[:5]] + [""]

    lines += ["## 一句话", ""]
    if open_d and due:
        lines.append("先处理 %d 条疑点、把 %d 篇到期的复习掉，再学新的。" % (len(open_d), len(due)))
    elif due:
        lines.append("这周先把 %d 篇到期的复习完，比学新的更值。" % len(due))
    elif open_d:
        lines.append("没有到期的，但有 %d 条疑点悬着，挑一条查清楚。" % len(open_d))
    else:
        lines.append("没有欠账。可以开一个新体系，或者把某篇从头复述一遍自测。")

    md = "\n".join(lines) + "\n"
    outdir = os.path.join((os.environ.get("VIBE_PI_HOME") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")), "reports")
    os.makedirs(outdir, exist_ok=True)
    fp = os.path.join(outdir, time.strftime("week-%Y-%m-%d.md", time.localtime(now)))
    try:
        with open(fp, "w", encoding="utf-8") as f:
            f.write(md)
    except Exception:
        fp = ""
    return md, fp
