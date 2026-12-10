import os
#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""结构化自检：不调模型，只验证「模型给坏 JSON 时本地能不能兜住」。

跑法：python selfcheck.py
"""
import json, os, sys, tempfile, time
_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, _HERE)
os.environ["VIBE_PI_HOME"] = tempfile.mkdtemp(prefix="vibepi-selfcheck-")  # 自检不污染真实数据目录

import server as S

PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("  ok   " if cond else "  FAIL ") + name + (("  <- " + str(detail)) if (detail and not cond) else ""))



def _set_algo(name):
    """临时切换排期算法，返回原值。老的 SM-2 用例要用它锁住策略。"""
    st = S.load_settings()
    old = (st.get("review") or {}).get("algorithm")
    st.setdefault("review", {})["algorithm"] = name
    S.save_settings(st)
    return old



def t_extract():
    print("[1] JSON 抽取")
    fenced = '废话\n```json\n{"title":"x"}\n```\n更多废话'
    check("代码块里的 JSON", S.extract_json(fenced)["title"] == "x")
    check("裸 JSON 带前后噪声", S.extract_json('前{"a":1}后')["a"] == 1)


def t_validate_repairs():
    print("[2] 坏输出兜底")
    bad = {
        "nodes": [
            {"id": "a", "label": "A", "plain": "甲", "x": 1.7, "y": -3, "tone": "wat"},
            {"id": "a", "label": "A2", "plain": "", "x": 0.4, "y": 0.5},
            {"id": "b", "label": "B", "x": 0.6, "y": 0.5, "tone": "warn"},
        ],
        "edges": [
            {"from": "a", "to": "b"},
            {"from": "a", "to": "zzz"},          # 悬空，应被丢弃
            {"from": "b", "to": "b"},            # 自环，应被丢弃
        ],
        "steps": [
            {"caption": "第一页", "focus": ["a"]},
            {"caption": "空的", "focus": ["nope"]},   # 无效 focus，应回退
        ],
    }
    spec, warn = S.validate(json.loads(json.dumps(bad)))
    ids = [n["id"] for n in spec["nodes"]]
    check("重复 id 被拆开", len(ids) == len(set(ids)) and len(ids) == 3, ids)
    check("坐标夹到 0.08-0.92 / 0.10-0.90",
          all(0.08 <= n["x"] <= 0.92 and 0.10 <= n["y"] <= 0.90 for n in spec["nodes"]))
    check("非法 tone 归为 main", {n["tone"] for n in spec["nodes"]} <= {"main", "input", "output", "warn"})
    check("悬空边与自环被丢", len(spec["edges"]) == 1, spec["edges"])
    check("无效 focus 有回退", all(s["focus"] for s in spec["steps"]))
    check("未覆盖节点被补进最后一页", set(ids) <= {x for s in spec["steps"] for x in s["focus"]},
          [s["focus"] for s in spec["steps"]])
    check("产生了警告说明", len(warn) >= 2, warn)


def t_validate_hard_fail():
    print("[3] 不可用输出")
    try:
        S.validate({"nodes": [{"id": "only"}], "edges": [], "steps": []})
    except ValueError:
        check("单节点图被拒绝", True)
    else:
        check("单节点图被拒绝", False)


def t_roundtrip():
    print("[4] 落盘与读取")
    spec, _ = S.validate({"title": "测", "summary": "s",
                          "nodes": [{"id": "a", "label": "A", "x": 0.2, "y": 0.3},
                                    {"id": "b", "label": "B", "x": 0.8, "y": 0.7}],
                          "edges": [{"from": "a", "to": "b", "label": "到"}],
                          "steps": [{"caption": "一", "focus": ["a"]},
                                    {"caption": "二", "focus": ["b"]}]})
    tid = S.save_topic(spec, "自检问题")
    rec = S.load_topic(tid)
    check("存进去能读回来", rec and rec["spec"]["title"] == "测")
    check("出现在列表里", any(t["id"] == tid for t in S.list_topics()))
    check("路径穿越被挡", S.load_topic("../../etc/passwd") is None and S.load_topic("..") is None)


def t_gates():
    print("[5] 请求闸门")
    ok = ["application/json", "application/json; charset=utf-8", " APPLICATION/JSON "]
    bad = [None, "", "text/plain", "application/x-www-form-urlencoded", "application/jsonish"]
    check("接受 application/json", all(S.ct_is_json(c) for c in ok), ok)
    check("拒绝非 JSON 类型", not any(S.ct_is_json(c) for c in bad), bad)
    check("无 Origin（命令行）放行", S.origin_ok(None) is True)
    check("本机来源放行", all(S.origin_ok(o) for o in
          ("http://127.0.0.1:8770", "http://localhost:9999", "http://[::1]:8770")))
    check("跨站来源拒绝", not any(S.origin_ok(o) for o in
          ("https://evil.com", "http://127.0.0.1.evil.com", "null", "https://127.0.0.1@evil.com")))


def t_http_gates():
    print("[6] HTTP 层（真起一个服务，不调模型）")
    import threading, http.client
    from http.server import ThreadingHTTPServer
    srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    def req(method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        c.request(method, path, body=body, headers=headers or {})
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, dict(r.getheaders()), data

    try:
        st, _, _ = req("POST", "/api/ask", '{"question":"x"}', {"Content-Type": "text/plain"})
        check("text/plain 被 415 拒绝", st == 415, st)

        st, _, _ = req("POST", "/api/ask", '{"question":"x"}',
                       {"Content-Type": "application/json", "Origin": "https://evil.com"})
        check("跨站 Origin 被 403 拒绝", st == 403, st)

        st, _, _ = req("POST", "/api/ask", '{"question":"  "}',
                       {"Content-Type": "application/json", "Origin": "http://127.0.0.1:%d" % port})
        check("本机 Origin 通过闸门（走到空问题 400）", st == 400, st)

        st, hd, body = req("GET", "/")
        check("首页 200", st == 200, st)
        check("带 X-Frame-Options", hd.get("X-Frame-Options") == "DENY", hd.get("X-Frame-Options"))
        check("带 CSP frame-ancestors", "frame-ancestors" in (hd.get("Content-Security-Policy") or ""))
        check("首页引用模块脚本", b'/js/app.js' in body)

        st, _, _ = req("GET", "/api/topic/..%2F..%2Fetc%2Fpasswd")
        check("路径穿越 404", st == 404, st)
    finally:
        srv.shutdown()


def t_retry():
    print("[7] 解析硬失败的重试（用假的 call_pi，不花额度）")
    good = json.dumps({"title": "重试成功",
                       "nodes": [{"id": "a", "label": "A", "x": 0.2, "y": 0.3},
                                 {"id": "b", "label": "B", "x": 0.8, "y": 0.7}],
                       "edges": [{"from": "a", "to": "b"}],
                       "steps": [{"caption": "一", "focus": ["a"]}, {"caption": "二", "focus": ["b"]}]},
                      ensure_ascii=False)
    calls = []
    def fake(q, note=None):
        calls.append(note is not None)
        return "这不是 JSON" if len(calls) == 1 else "```json" + chr(10) + good + chr(10) + "```"

    orig = S.call_pi
    S.call_pi = fake
    try:
        spec, warn, attempts = S.ask_model("随便问一句")
    finally:
        S.call_pi = orig
    check("第一次坏 → 重试一次", attempts == 2 and len(calls) == 2, calls)
    check("重试时带上了错误说明", calls[1] is True, calls)
    check("重试后拿到可用的图", spec.get("title") == "重试成功")

    calls.clear()
    def fake_always_bad(q, note=None):
        calls.append(note is not None)
        return "还是垃圾"
    S.call_pi = fake_always_bad
    try:
        S.ask_model("随便问一句")
    except Exception:
        check("两次都坏就放弃，不无限重试", len(calls) == 2, calls)
    else:
        check("两次都坏就放弃，不无限重试", False)
    finally:
        S.call_pi = orig


def t_frontend_syntax():
    print("[8] 前端模块语法（拆分后用 ES Modules）")
    import shutil, subprocess, os
    html_p = os.path.join(_HERE, "index.html")
    check("index.html 存在", os.path.isfile(html_p))
    src = open(html_p, encoding="utf-8").read()
    check("用 type=module 加载 app.js", 'type="module"' in src and '/js/app.js' in src)
    node = shutil.which("node")
    jdir = os.path.join(_HERE, "js")
    files = sorted(f for f in os.listdir(jdir) if f.endswith(".js")) if os.path.isdir(jdir) else []
    check("模块文件齐全", len(files) >= 3, files)
    alljs = ""
    for f in files:
        alljs += open(os.path.join(jdir, f), encoding="utf-8").read()
    if node:
        bad = []
        for f in files:
            r = subprocess.run([node, "--check", os.path.join(jdir, f)], capture_output=True, text=True)
            if r.returncode != 0:
                bad.append((f, (r.stderr or "").strip()[:160]))
        check("每个模块语法通过", not bad, bad)
    else:
        print("  skip 没装 node，跳过语法检查")
    check("导出函数已定义", "svgToPng" in alljs and "exportLongPng" in alljs)
    check("导出按钮已接线", 'id="png"' in src and 'id="svg"' in src)
    check("讲解面板与自测入口存在", 'id="exbody"' in src and 'id="quizBtn"' in src)
    check("两个窗口各自独立：画新的(#q) / 追问(#fq)", 'id="q"' in src and 'id="fq"' in src and 'id="fgo"' in src)
    check("一框两用的旧按钮已移除", 'id="newdraw"' not in src)
    check("追问窗接线到 followUp", "followUp(" in alljs and "#fq" in alljs)
    check("core 导出基础件", 'export function esc' in open(os.path.join(jdir, "core.js"), encoding="utf-8").read())


def t_notes_and_review():
    print("[9] 笔记与复盘")
    spec, _ = S.validate({"title": "测笔记", "summary": "一句话",
                          "nodes": [{"id": "a", "label": "甲", "plain": "第一个", "rank": 0},
                                    {"id": "b", "label": "乙", "plain": "第二个", "rank": 1}],
                          "edges": [{"from": "a", "to": "b", "label": "导致"}],
                          "steps": [{"caption": "小结一", "focus": ["a"], "detail": "这里讲原因。",
                                     "points": ["要点A", "要点B"]},
                                    {"caption": "小结二", "focus": ["b"], "detail": "这里讲结果。",
                                     "points": ["要点C"]}],
                          "quiz": [{"q": "为什么会这样？", "a": "因为甲导致了乙。"}]})
    _old_algo = _set_algo("sm2")
    tid = S.save_topic(spec, "测笔记")
    rec = S.load_topic(tid)
    md = S.to_markdown(rec)
    check("笔记有分页讲解", "## 分页讲解" in md and "这里讲原因。" in md)
    check("笔记有要点", "- 要点A" in md)
    check("笔记有术语", "## 术语" in md and "**甲** — 第一个" in md)
    check("笔记有关系", "甲 → 乙（导致）" in md)
    check("笔记有自测与答案", "## 自测" in md and "参考答案：因为甲导致了乙。" in md)
    check("新记录默认一天后复盘", S.review_due(rec) is False and rec.get("quiz") in (None, []))

    # 打分：2 分不该跳太远，1 分该回到 1 天
    S.handle_review({"id": tid, "score": 2})
    d1 = S.load_topic(tid)["intervalDays"]
    S.handle_review({"id": tid, "score": 2})
    d2 = S.load_topic(tid)["intervalDays"]
    S.handle_review({"id": tid, "score": 2})
    d3 = S.load_topic(tid)["intervalDays"]
    check("「有卡顿」间隔温和且递增", d1 == 3 and d3 < 15 and d3 >= d2 >= d1, (d1, d2, d3))
    S.handle_review({"id": tid, "score": 1})
    r = S.load_topic(tid)
    check("「没想起来」回到 1 天", r["intervalDays"] == 1)
    check("复盘次数被记录", len(r["reviews"]) == 4)
    check("非法分数被拒", S.handle_review({"id": tid, "score": 9})[0] == 400)
    _set_algo(_old_algo or "fsrs")
    S.handle_review({"id": tid, "score": 3})
    S.handle_review({"id": tid, "score": 3})
    S.handle_review({"id": tid, "score": 3})
    check("间隔有上限（<60 天）", S.load_topic(tid)["intervalDays"] <= 60)

    check("我的理解可保存", S.handle_mynote({"id": tid, "text": "我的复述"})[0] == 200
                        and "## 我的理解" in S.to_markdown(S.load_topic(tid)))


def _mk_spec(detail="原正文", quiz=None):
    spec, _ = S.validate({
        "title": "测评分", "summary": "一句话",
        "nodes": [{"id": "a", "label": "甲", "rank": 0}, {"id": "b", "label": "乙", "rank": 1}],
        "edges": [{"from": "a", "to": "b", "label": "导致"}],
        "steps": [{"caption": "小结一", "focus": ["a"], "detail": detail, "points": ["要点A"]}],
        "quiz": quiz or [{"q": "为什么？", "a": "因为甲导致乙。"}],
    })
    return spec


def t_grading():
    print("[10] 自动评分")
    good = {"score": 3, "verdict": "对", "covered": ["甲"], "missing": [], "correction": ""}
    print_grade = S._norm_grade
    check("满分原样保留", print_grade(good)["score"] == 3)
    check("分数被夹到 0-3", print_grade({"score": 9})["score"] == 3
          and print_grade({"score": -2})["score"] == 0)
    check("非法分数返回 None", print_grade({"score": "abc"}) is None)
    check("缺项最多 3 条", len(print_grade({"score": 1, "missing": ["1", "2", "3", "4", "5"]})["missing"]) == 3)

    # 空白答案：不许调用模型
    def boom(*a, **k):
        raise AssertionError("空白答案不应该调用模型")
    orig = S.call_pi
    S.call_pi = boom
    try:
        g = S.grade_answer("问", "答", "ctx", "   ")
        check("空白答案直接 0 分且不调模型", g["score"] == 0 and g["model"] == "rule")
        # 模型挂掉 → None（上层降级自评）
        try:
            S.call_pi = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom"))
            check("模型不可用返回 None", S.grade_answer("问", "答", "ctx", "我的答案") is None)
        finally:
            S.call_pi = orig
    finally:
        S.call_pi = orig

    # 主模型失败 → 备用模型接上
    calls = []
    def flaky(q, note=None, system=None, model=None, timeout=None):
        calls.append(model)
        if len(calls) == 1:
            raise RuntimeError("primary down")
        return "```json\n" + json.dumps({"score": 2, "verdict": "部分", "missing": ["漏一处"]}) + "\n```"
    S.call_pi = flaky
    try:
        g = S.grade_answer("问", "答", "ctx", "我的答案")
        check("主模型挂了会自动换备用模型", g and g["score"] == 2 and g["fallback"] is True and len(calls) == 2, calls)
    finally:
        S.call_pi = orig

    # 记录：自动分 → 覆盖（这段断言的是 SM-2 的系数换算，锁住算法）
    _old_algo2 = _set_algo("sm2")
    spec = _mk_spec()
    tid = S.save_topic(spec, "测评分")
    S.call_pi = lambda *a, **k: "```json\n" + json.dumps({"score": 1, "verdict": "错", "missing": ["机制"]}) + "\n```"
    try:
        code, out = S.handle_review({"id": tid, "qIndex": 0, "answer": "我答了"})
    finally:
        S.call_pi = orig
    check("有答案就走自动评分", code == 200 and out.get("source") == "auto" and out.get("score") == 1, out)
    code, out = S.handle_review({"id": tid, "qIndex": 0, "selfScore": 3})
    r = S.load_topic(tid)
    last = (r.get("reviews") or [])[-1]
    check("自评覆盖不新增记录", last.get("override") is True and last.get("finalScore") == 3 and len(r["reviews"]) == 1)
    check("覆盖后按新分排期", 2 <= r["intervalDays"] <= 7, r["intervalDays"])   # prev=1 × 系数≈2.2


def t_quality():
    print("[11] 质量核查")
    spec = _mk_spec(detail="冬天地球离太阳远所以冷，夏天近所以热。")
    tid = S.save_topic(spec, "测核查")
    before = S.load_topic(tid)["spec"]

    # 1) 有问题 → revise，并且只改正文不改结构
    S.critic_review = lambda sp, q, m=None: {"issues": [{"page": 1, "level": "fact", "quote": "冬天离太阳远",
                                                 "problem": "四季不是距离造成的", "fix": "改说地轴倾斜"}],
                                      "verdict": "revise", "scores": {"accuracy": 1, "depth": 2, "clarity": 3},
                                      "model": "stub", "rubric": "v1"}
    S.revise_details = lambda sp, iss, q: [{"page": 1, "detail": "修订后的正确正文。", "points": ["倾斜"]}]
    S.quality_job(tid, "测核查")
    rec = S.load_topic(tid)
    q1 = rec.get("quality") or {}
    after = rec["spec"]
    check("有 fact 级问题 → revise", q1.get("status") == "revise", q1.get("status"))
    check("正文被替换", after["steps"][0]["detail"] == "修订后的正确正文。")
    check("结构未被改动", len(after["nodes"]) == len(before["nodes"])
          and len(after["edges"]) == len(before["edges"])
          and len(after["steps"]) == len(before["steps"]))
    check("记录 rivise 标记", q1.get("revised") is True)

    # 2) 没问题 → pass
    S.critic_review = lambda sp, q, m=None: {"issues": [], "verdict": "pass",
                                     "scores": {"accuracy": 5, "depth": 5, "clarity": 5},
                                     "model": "stub", "rubric": "v1"}
    S.quality_job(tid, "测核查")
    check("无问题 → pass", (S.load_topic(tid).get("quality") or {}).get("status") == "pass")

    # 3) 核查自己炸了 → failed，不许停在 pending
    def boom(sp, q, m=None):
        raise RuntimeError("critic down")
    S.critic_review = boom
    S.quality_job(tid, "测核查")
    qq = S.load_topic(tid).get("quality") or {}
    check("核查失败落 failed", qq.get("status") == "failed", qq.get("status"))
    check("失败原因被记录", bool(qq.get("error")))


def t_settings():
    print("[12] 设置与手动排期")
    st = S.load_settings()
    check("默认有复盘策略", st["review"]["firstInterval"]["good"] == 7 and st["review"]["maxInterval"] == 60)

    clean, notes = S.validate_settings({"review": {"maxInterval": 99999}})
    check("越界值被夹回并提示", clean["review"]["maxInterval"] == 3650 and notes, notes)
    clean, notes = S.validate_settings({"不存在的键": 1})
    check("未知设置被忽略", clean == {} and notes)
    clean, notes = S.validate_settings({"review": {"firstInterval": {"wrong": 2}}})
    check("只收认识的子键", clean == {"review": {"firstInterval": {"wrong": 2}}}, clean)

    # 自定义策略要真的影响排期
    st2 = json.loads(json.dumps(st))
    st2["review"]["firstInterval"]["wrong"] = 5
    days, ef = S.next_interval(1, 0, 2.5, st2)
    check("改「没想起来」为 5 天 → 排期变 5 天", days == 5, days)
    st2["review"]["maxInterval"] = 10
    st2["review"]["growth"]["partial"] = 2.0
    days, ef = S.next_interval(2, 8, 2.5, st2)
    check("上限对 2 分也生效", days == 10, days)

    # 落盘 + 读回
    S.save_settings({"review": {"firstInterval": {"wrong": 4}}})
    check("设置能落盘读回", S.load_settings()["review"]["firstInterval"]["wrong"] == 4)
    S.save_settings({"review": {"firstInterval": {"wrong": 1}}})

    # 评分开关
    S.save_settings({"grading": {"enabled": False}})
    check("关掉自动评分后直接返回 None",
          S.grade_answer("问", "答", "ctx", "有答案") is None)
    S.save_settings({"grading": {"enabled": True}})

    # 手动排期
    spec = _mk_spec()
    tid = S.save_topic(spec, "测排期")
    code, out = S.handle_schedule({"id": tid, "days": 30})
    rec = S.load_topic(tid)
    check("手动排到 30 天后", code == 200 and 29 <= out["intervalDays"] <= 30, out.get("intervalDays"))
    check("记录标记为手动", rec.get("manualSchedule") is True)
    check("排期日志有记录", len(rec.get("scheduleLog") or []) == 1)
    check("参数非法被拒", S.handle_schedule({"id": tid})[0] == 400
                        and S.handle_schedule({"id": tid, "days": 99999})[0] == 400)

    # 页数：auto 不加约束，钉死时写入硬约束
    S.save_settings({"generate": {"pages": "auto"}})
    check("auto 不加页数约束", S.page_hint() == "")
    S.save_settings({"generate": {"pages": 4}})
    hint = S.page_hint()
    check("钉死 4 页会写进提示词", "正好输出 4 页" in hint)
    S.save_settings({"generate": {"pages": 99}})
    check("非法页数不生效", S.page_hint() == "")
    S.save_settings({"generate": {"pages": "auto"}})


def t_robustness():
    print("[13] 数据健壮性与守护接口")
    # 原子写：不留 .tmp
    rec = {"id": "atomic-test01", "question": "q", "spec": {"title": "t", "nodes": [], "edges": [], "steps": []}}
    path = S.topic_path(rec["id"])
    S.atomic_write_json(path, rec)
    check("原子写后没有残留 .tmp", not os.path.exists(path + ".tmp"))
    check("原子写内容可读", json.load(open(path, encoding="utf-8"))["id"] == rec["id"])

    # 坏文件：读它返回 None，且被隔离
    bad = S.topic_path("broken-test01")
    open(bad, "w", encoding="utf-8").write("{ this is not json ")
    got = S.load_topic("broken-test01")
    check("坏 JSON 返回 None 而不是抛异常", got is None)
    check("坏文件被挪进 corrupt/", not os.path.exists(bad)
          and os.path.exists(os.path.join(S.CORRUPT_DIR, "broken-test01.json.bad")))

    # 列表接口不被坏文件拖垮
    open(S.topic_path("broken-test02"), "w", encoding="utf-8").write("[[[")
    try:
        n = len(S.list_topics())
        check("列表仍能返回（跳过坏文件）", n >= 1, n)
    except Exception as e:
        check("列表仍能返回（跳过坏文件）", False, e)

    # 复检挑选：只有「有正文 + 该查」的才进候选
    good = _mk_spec(detail="有正文")
    tid = S.save_topic(good, "复检候选测试")
    cands = S.sweep_candidates(limit=50)
    check("没质检过的会被挑中", tid in cands)
    S._set_quality(tid, status="pass", issues=[], scores={})
    cands2 = S.sweep_candidates(limit=50)
    check("刚查过的暂时不再挑", tid not in cands2)
    # 超过 7 天会重新挑
    rec = S.load_topic(tid)
    rec["quality"]["at"] = time.time() - 8 * 86400
    rec["updatedAt"] = time.time() - 8 * 86400
    S.write_rec(rec)
    check("超过 7 天重新进候选", tid in S.sweep_candidates(limit=50))

    # 删除 / 回收站
    code, _ = S.handle_delete({"id": "nope-123456"})
    check("删除不存在的话题 404", code == 404, code)
    code, _ = S.handle_restore({"id": "nope-123456"})
    check("恢复不存在的 404", code == 404, code)
    code, _ = S.handle_purge({"id": "nope-123456"})
    check("彻底删除不存在的 404", code == 404, code)
    check("回收站清单可读", isinstance(S._trash_index(), list))

    # 疑点闭环
    check("疑点列表可读", isinstance(S.collect_doubts(), list))
    code, _ = S.handle_doubt_create({"topicId": "x", "text": ""})
    check("空疑点被拒", code == 400, code)
    code, _ = S.handle_doubt_update({"topicId": "nope-123456", "doubtId": "d1", "status": "open"})
    check("不存在的话题 404", code == 404, code)

    # 概念整理：冲突检测
    import organize as O
    fake = {"甲": {"plains": [("一种完全不同的说法甲", "A", "t1"), ("另一种说法乙", "B", "t2")],
                   "topics": ["A", "B"], "points": [], "tags": set(), "pages": []}}
    made, conf = O.build_cards(fake, dry=True)
    check("整理能生成概念卡", made == 1, made)
    check("能识别定义冲突", conf == 1, conf)

    # HTML 结构（样式改外链后，要确认外链存在且文件非空，否则整页裸奔）
    html = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "index.html"), encoding="utf-8").read()
    check("样式外链存在", 'href="/css/app.css"' in html)
    css_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "css", "app.css")
    check("样式文件存在且非空", os.path.isfile(css_path) and os.path.getsize(css_path) > 20000,
          os.path.getsize(css_path) if os.path.isfile(css_path) else "缺失")
    check("页面不再内联样式", "<style>" not in html)
    check("body 结构完整", html.count("<body>") == 1 and html.count("</body>") == 1)
    check("div 标签配平", html.count("<div") == html.count("</div>"),
          (html.count("<div"), html.count("</div>")))
    check("有内联 favicon", 'rel="icon"' in html)

    # 文风自检
    bad = "值得注意的是——这不是巧合，而是设计。核心是：速度。"
    hits = S.style_hits(bad)
    check("能抓到破折号", any(h[0] == "破折号" for h in hits), hits)
    check("能抓到翻案腔", any("翻案腔" in h[0] for h in hits), hits)
    check("能抓到路标词", any(h[1] == "值得注意的是" for h in hits), hits)
    check("干净文本零命中", S.style_hits("水在零度结冰，体积变大，所以冰会浮。") == [])
    sp = {"steps": [{"detail": "这不是巧合，而是必然。", "points": []}]}
    check("整篇统计能穿透到 detail", len(S.spec_style_hits(sp)) >= 1)

    # 体系层
    check("体系列表可读", isinstance(S.list_courses(), list))
    check("不存在的体系返回 None", S.load_course("nope-123456") is None)
    check("路径穿越被挡（体系）", S.load_course("../../etc/passwd") is None)
    code, _ = S.handle_course_create({"goal": "x"})
    check("缺少标题返回 400", code == 400, code)
    check("未学节点掌握度为 none", S.node_mastery({}) == "none")
    check("掌握度五档齐全", set(["none", "new", "weak", "learning", "mastered"]) ==
          {S.node_mastery({}), S.node_mastery({"topicId": "x"})} | {"new", "weak", "learning", "mastered"})

    # 看板字段：未来 7 天 + 连续天数
    st = S.stats()
    check("stats 有 7 天到期数组", len(st.get("upcoming") or []) == 7, st.get("upcoming"))
    check("stats 有连续天数", isinstance(st.get("streak"), int), st.get("streak"))

    # healthz 字段
    import threading, http.client
    from http.server import ThreadingHTTPServer
    srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        c.request("GET", "/healthz")
        r = c.getresponse()
        body = json.loads(r.read())
        c.close()
        check("/healthz 返回 ok", r.status == 200 and body.get("ok") is True)
        for k in ("version", "uptime", "topics", "model", "dataDir", "pid"):
            if k not in body:
                check("/healthz 含字段 " + k, False)
                break
        else:
            check("/healthz 含全部关键字段", True)
    finally:
        srv.shutdown()


def t_followup_patch():
    print("[14] 追问 patch 协议")
    spec = _mk_spec(detail="原正文")
    tid = S.save_topic(spec, "追问测试")
    rec = S.load_topic(tid)
    base_nodes = len(rec["spec"]["nodes"])
    base_steps = len(rec["spec"]["steps"])

    # 正常 patch：加一个节点 + 一条边 + 一页
    patch = {"addNodes": [{"id": "c", "label": "丙", "plain": "第三个", "rank": 1}],
             "addEdges": [{"from": "a", "to": "c", "label": "再来"}],
             "addSteps": [{"caption": "第三页", "focus": ["c"], "detail": "新正文", "points": ["要点"]}],
             "note": "补了一个分支"}
    kind, msg = S.validate_patch(patch, rec["spec"])
    check("正常 patch 判为 ok", kind == "ok", (kind, msg))
    new_spec, info = S.merge_patch(rec["spec"], patch, "t2")
    check("节点被加上并带溯源", len(new_spec["nodes"]) == base_nodes + 1
          and new_spec["nodes"][-1]["origin"] == "t2")
    check("页被加上", len(new_spec["steps"]) == base_steps + 1)
    check("连线被加上", info["addedEdges"] == 1)

    # 越界
    kind, msg = S.validate_patch({"outOfScope": True, "note": "换了主题"}, rec["spec"])
    check("越界被识别", kind == "out_of_scope" and "换了主题" in msg)

    # 纯文字（不动图）
    kind, msg = S.validate_patch({"chatDetail": "时间常数是 RC"}, rec["spec"])
    check("只答文字被识别", kind == "chat_only" and "RC" in msg)

    # 改动过大
    big = {"addNodes": [{"id": x, "label": "x"} for x in ("p", "q", "r")],
           "updateSteps": [{"index": 0, "detail": "改"}]}
    kind, msg = S.validate_patch(big, {"nodes": [{"id": i} for i in range(5)], "steps": [{"focus": []}]})
    check("改动超过一半被拒", kind == "too_big", (kind, msg))

    # 悬空连线被丢
    _, info2 = S.merge_patch(rec["spec"], {"addEdges": [{"from": "a", "to": "不存在"}]}, "t3")
    check("悬空连线被丢弃并记警告", info2["addedEdges"] == 0 and info2["warnings"])

    # 手改过的页不被 patch 覆盖
    spec2 = _mk_spec(detail="我手写的")
    spec2["steps"][0]["editedBy"] = "user"
    tid2 = S.save_topic(spec2, "保护测试")
    rec2 = S.load_topic(tid2)
    _, info3 = S.merge_patch(rec2["spec"], {"updateSteps": [{"index": 0, "detail": "模型想改"}]}, "t4")
    check("手改过的页不被覆盖", S.load_topic(tid2)["spec"]["steps"][0]["detail"] == "我手写的"
          or info3["updatedSteps"] == [], info3)


def t_notes_export():
    print("[15] 笔记文件树")
    spec, _ = S.validate({"title": "笔记测试", "summary": "一句话",
                          "nodes": [{"id": "a", "label": "甲", "plain": "第一个", "rank": 0},
                                    {"id": "b", "label": "乙", "plain": "第二个", "rank": 1}],
                          "edges": [{"from": "a", "to": "b", "label": "导致"}],
                          "steps": [{"caption": "第一页", "focus": ["a"], "detail": "正文 $x^2$", "points": ["要点"]}],
                          "quiz": [{"q": "为什么", "a": "因为甲"}], "tags": ["测试"]})
    tid = S.save_topic(spec, "笔记测试")
    rec = S.load_topic(tid) or {}
    md = S.note_markdown(rec)
    for part in ("---", "tags: [测试]", "## 大纲", "## 术语", "[[甲]]", "## 关系", "## 自测"):
        check("笔记含 " + part, part in md)
    check("公式进笔记", "$x^2$" in md)

    path = S.export_note(rec)
    check("笔记文件落盘", bool(path) and os.path.isfile(path), path)
    check("文件名可读", "笔记测试" in os.path.basename(path), os.path.basename(path))

    S.rebuild_notes_index(force=True)
    idx = os.path.join(S.NOTES_DIR, "INDEX.md")
    check("INDEX.md 生成", os.path.isfile(idx))
    content = open(idx, encoding="utf-8").read()
    check("索引按标签分组", "## 测试" in content, content[:60])
    check("索引里有这篇", "笔记测试" in content)


def t_topic_boundary():
    print("[16] 话题边界：重新画 vs 追问")
    q, m = S.split_intent("重新画：为什么冬天冷")
    check("「重新画：」判为新话题", m == "new" and q == "为什么冬天冷", (q, m))
    q, m = S.split_intent("换一篇: 讲讲 TCP")
    check("「换一篇:」判为新话题", m == "new" and q == "讲讲 TCP", (q, m))
    q, m = S.split_intent("追问：那如果是夏天呢")
    check("「追问：」判为追问", m == "follow" and q == "那如果是夏天呢", (q, m))
    q, m = S.split_intent("重新画一张图，字号调大")
    check("不带冒号的「重新画一张图」仍是追问", m == "" and q.startswith("重新画"), (q, m))
    q, m = S.split_intent("新话题这件事怎么看")
    check("不带冒号的「新话题」不误判", m == "", (q, m))
    q, m = S.split_intent("  追问:带空格  ")
    check("允许空格与半角冒号", m == "follow" and q == "带空格", (q, m))

    # 强制追问：模型判越界也必须给出文字答案，不把问题丢回给用户
    spec = _mk_spec()
    tid = S.save_topic(spec, "越界追问")
    orig = S.call_pi
    S.call_pi = lambda *a, **k: '```json\n{"outOfScope": true, "note": "这问到光学去了"}\n```'
    try:
        res, err = S.ask_followup(tid, "为什么天空是蓝的", force_follow=True)
    finally:
        S.call_pi = orig
    check("强制追问不抛越界", err is None and isinstance(res, dict) and res.get("kind") == "chat", res)
    check("强制追问给了文字内容", "光学" in (res.get("answer") or ""), res.get("answer"))
    last = (S.load_topic(tid).get("turns") or [])[-1]
    check("强制追问写进追问记录", last.get("forcedFollow") is True and last.get("kind") == "chat", last)

    # 不强制时保持原来的越界语义（交给界面让用户选）
    S.call_pi = lambda *a, **k: '```json\n{"outOfScope": true, "note": "换了主题"}\n```'
    try:
        res2, _ = S.ask_followup(tid, "为什么天空是蓝的")
    finally:
        S.call_pi = orig
    check("自动模式仍报越界", isinstance(res2, dict) and res2.get("kind") == "out_of_scope", res2)


def t_round_schedule():
    print("[17] 轮末按均分排期")
    _old_algo3 = _set_algo("sm2")
    spec = _mk_spec(quiz=[{"q": "一？", "a": "答一"}, {"q": "二？", "a": "答二"}, {"q": "三？", "a": "答三"}])
    tid = S.save_topic(spec, "轮末排期")
    code, o1 = S.handle_review({"id": tid, "qIndex": 0, "selfScore": 1})
    check("第 1 题不排期", o1.get("ok") and o1.get("scheduled") is False and "intervalDays" not in o1, o1)
    code, o2 = S.handle_review({"id": tid, "qIndex": 1, "selfScore": 3})
    check("第 2 题不排期", o2.get("scheduled") is False, o2)
    check("中途进度可见", o2.get("answered") == 2 and o2.get("total") == 3, o2)
    code, o3 = S.handle_review({"id": tid, "qIndex": 2, "selfScore": 3})
    check("答齐后一次性排期", o3.get("scheduled") is True and o3.get("intervalDays"), o3)

    st = S.load_settings()
    st["_reviewCount"] = 0
    exp_days, _ = S.next_interval(2, 0, float(st["review"]["ease"]["start"]), st)
    check("间隔按均分（1,3,3→2 档）算，而不是最后一题",
          o3.get("intervalDays") == exp_days and o3["policy"]["avgScore"] == 2,
          (o3.get("intervalDays"), exp_days, o3.get("policy")))
    rec = S.load_topic(tid)
    _set_algo(_old_algo3 or "fsrs")
    check("均分被记下来", abs(float(rec["policy"]["avg"]) - 2.33) < 0.02, rec.get("policy"))
    check("轮次推进到 2", int(rec.get("round") or 0) == 2, rec.get("round"))
    check("三题都记在同一轮", all(int(r.get("round") or 0) == 1 for r in rec["reviews"]),
          [r.get("round") for r in rec["reviews"]])

    # 单题话题照旧：答完立刻排期（回归）
    spec1 = _mk_spec()
    tid1 = S.save_topic(spec1, "单题排期")
    code, s1 = S.handle_review({"id": tid1, "qIndex": 0, "selfScore": 3})
    check("单题话题立即排期", s1.get("scheduled") is True and s1.get("intervalDays"), s1)


def t_style_pages():
    print("[18] 文风只改命中页")
    bad = "不是这样，而是那样。不是甲，而是乙。——总结：好的。让我们开始。"
    check("脏页命中非空", len(S.step_style_hits({"detail": bad, "points": []})) >= 4,
          S.step_style_hits({"detail": bad, "points": []}))
    check("干净页不命中", S.step_style_hits({"detail": "水汽凝结成小水滴，所以云是白的。", "points": ["凝结"]}) == [])

    spec = _mk_spec(detail="水汽凝成小水滴，所以云看起来是白的，跟散射无关。")
    called = {"n": 0}
    orig = S.call_pi
    S.call_pi = lambda *a, **k: called.__setitem__("n", called["n"] + 1) or "{}"
    try:
        out = S.soften_style(spec)
    finally:
        S.call_pi = orig
    check("命中不足四次不调模型", called["n"] == 0 and out["style"]["fixed"] is False, out.get("style"))

    spec2 = _mk_spec(detail=bad)
    spec2["steps"].append({"caption": "第二页", "focus": ["b"],
                           "detail": "这一页是干净的，讲的是因果链条，没有那些腔调。", "points": ["因果"]})
    prompts = []

    def fake(prompt, **k):
        prompts.append(prompt)
        return ('```json\n{"details": ["水汽凝成小水滴以后，各种颜色的光被均匀地散开，'
                '所以云看上去是白的，和天空的蓝不是一回事，这里只改这一页的正文。"]}\n```')

    S.call_pi = fake
    try:
        out2 = S.soften_style(spec2)
    finally:
        S.call_pi = orig
    sent = json.loads(prompts[0].split("\n", 1)[1])["details"] if prompts else []
    check("只发命中的一页", len(prompts) == 1 and len(sent) == 1, (len(prompts), len(sent)))
    check("只跑一轮并记账", out2["style"]["passes"] == 1 and out2["style"]["rewrittenPages"] == 1,
          out2.get("style"))
    check("干净页没被动", spec2["steps"][1]["detail"].startswith("这一页是干净的"), spec2["steps"][1])


def t_clarify():
    check("没有补答时原样返回", S.compose_answers("Q", []) == "Q" and S.compose_answers("Q", None) == "Q")
    q = S.compose_answers("什么是熵", [{"q": "你想弄懂哪一层", "a": "热量为什么单向流"}])
    check("补答拼进提问", "【学生补充" in q and "热量为什么单向流" in q, q[-80:])
    q2 = S.compose_answers("Q", [{"q": "空答案", "a": ""}])
    check("空答案不拼", q2 == "Q", q2)

    orig = S.call_pi
    S.call_pi = lambda *a, **k: '```json\n{"questions":[{"q":"你卡在哪一步","options":["公式看不懂","不知道用在哪","两者都有"]},{"q":"第二个问题","options":["是"]},{"q":"第三个应被丢弃","options":["x"]}]}\n```'
    try:
        code, out = S.handle_clarify({"question": "什么是卷积"})
    finally:
        S.call_pi = orig
    qs = out.get("questions") or []
    check("最多两问", len(qs) == 2, len(qs))
    check("候选答案保留", qs and qs[0]["options"][0] == "公式看不懂", qs[:1])

    def boom(*a, **k):
        raise RuntimeError("down")
    S.call_pi = boom
    try:
        code2, out2 = S.handle_clarify({"question": "什么是卷积"})
    finally:
        S.call_pi = orig
    check("模型挂了就空着", out2.get("questions") == [] and out2.get("degraded") is True, out2)
    check("缺问题返回 400", S.handle_clarify({})[0] == 400)


def t_concepts():
    spec = _mk_spec(detail="水在零度结冰，体积变大，所以冰浮在水面上。")
    tid = S.save_topic(spec, "为什么冰会浮")
    cid = S.create_concept_from_topic(tid, spec, "为什么冰会浮")
    c = S.load_concept(cid)
    check("建卡成功", bool(c) and c.get("topicId") == tid, c and c.get("id"))
    check("卡片带名称与一句话", c and c.get("name") and c.get("oneLine") is not None, c and c.get("name"))
    check("状态有页数", c and c["status"]["total"] == len(spec["steps"]), c and c["status"])
    cid2 = S.create_concept_from_topic(tid, spec, "为什么冰会浮")
    check("同一话题不重复建卡", cid2 == cid and len([x for x in S.list_concepts() if x["topicId"] == tid]) == 1)
    check("列表能读到", any(x["id"] == cid for x in S.list_concepts()))

    tid2 = S.save_topic(spec, "什么是浮力")
    cid2 = S.create_concept_from_topic(tid2, spec, "什么是浮力")
    code, out = S.handle_concept_link({"from": cid, "to": cid2, "type": "prereq"})
    check("能建概念边", code == 200 and out["concept"]["links"][0]["type"] == "prereq", out.get("concept", {}).get("links"))
    code2, _ = S.handle_concept_link({"from": cid, "to": cid2, "type": "related"})
    c = S.load_concept(cid)
    check("同一对概念只留一条边", code2 == 200 and len(c["links"]) == 1 and c["links"][0]["type"] == "related", c["links"])
    check("禁止自连", S.handle_concept_link({"from": cid, "to": cid})[0] == 400)
    code3, out3 = S.handle_concept_unlink({"from": cid, "to": cid2})
    check("能删概念边", code3 == 200 and out3["removed"] == 1 and not S.load_concept(cid)["links"], out3)


def t_concept_cleanup():
    spec = _mk_spec(detail="压力差产生浮力，排开液体的重量等于浮力。")
    tid = S.save_topic(spec, "浮力是怎么来的")
    cid = S.create_concept_from_topic(tid, spec, "浮力是怎么来的")
    check("删除前卡还在", bool(S.load_concept(cid)))
    code, _ = S.handle_delete({"id": tid})
    check("删话题成功", code == 200, code)
    check("删话题后卡一并消失", S.load_concept(cid) is None, cid)
    check("删不存在的卡返回 404", S.handle_concept_delete({"id": "cnotexist"})[0] == 404)


def t_concept_orphan():
    # 手动写一张指向不存在话题的卡，列表不应把它放出来
    import json as _json, os as _os
    cid = "corphan0001"
    rec = {"id": cid, "name": "孤儿卡", "oneLine": "", "topicId": "20990101-000000-nope",
           "links": [], "systems": [], "status": {"total": 0}}
    S.save_concept(rec)
    names = [x["name"] for x in S.list_concepts()]
    check("孤儿卡不进列表", "孤儿卡" not in names, names)
    _os.remove(S.concept_path(cid))


def t_course_concept():
    cid = "20260101-000000-test"
    S.save_course({"id": cid, "title": "测试体系", "createdAt": 0,
                   "nodes": [{"id": "n1", "label": "测试概念", "plain": "一句话", "deps": []}],
                   "edges": []})
    orig = S.ask_model
    S.ask_model = lambda q: (_mk_spec(detail="这是讲清楚的一段话，先说现象，再说原因。"), [], 1)
    try:
        code, out = S.handle_course_learn({"courseId": cid, "nodeId": "n1"})
    finally:
        S.ask_model = orig
    check("课程节点能生成", code == 200 and out.get("created") is True, out.get("error"))
    tid = out.get("topicId")
    concept = S.concept_of_topic(tid)
    check("课程生成也会建卡", bool(concept), concept and concept.get("id"))
    check("卡挂在体系上", bool(concept) and concept.get("systems") == [cid], concept and concept.get("systems"))
    code2, out2 = S.handle_course_learn({"courseId": cid, "nodeId": "n1"})
    check("再点一次不重复生成", code2 == 200 and out2.get("created") is False, out2.get("created"))


def t_fsrs():
    print("[21] FSRS 调度")
    _set_algo("fsrs")
    import fsrs as F
    check("r=0.9 时间隔等于稳定度", F.interval_for(0.9, 10) == 10, F.interval_for(0.9, 10))
    check("要记得更牢就提前复习", F.interval_for(0.95, 10) < F.interval_for(0.9, 10),
          (F.interval_for(0.95, 10), F.interval_for(0.9, 10)))
    check("忘得越多间隔越短", F.interval_for(0.8, 10) > F.interval_for(0.9, 10), F.interval_for(0.8, 10))
    check("retrievability 随时间下降", F.retrievability(1, 10) > F.retrievability(20, 10),
          (F.retrievability(1, 10), F.retrievability(20, 10)))

    st = {}
    iv = {}
    for g, name in ((2, "hard"), (3, "good"), (4, "easy")):
        s1, _ = F.review({}, g, 0)
        iv[name] = F.interval_for(0.9, s1["s"])
    check("首次评分 easy > good > hard", iv["easy"] > iv["good"] > iv["hard"], iv)

    s3, _ = F.review({}, 3, 0)
    s4, _ = F.review(s3, 3, 3)
    check("复习成功稳定度上升", s4["s"] > s3["s"], (s3["s"], s4["s"]))
    s5, _ = F.review(s4, 1, 10)
    check("遗忘后稳定度下降", s5["s"] < s4["s"], (s4["s"], s5["s"]))
    check("遗忘会被计数", s5.get("lapses") == 1, s5)

    # 与话题记录打通
    spec, _ = S.validate({"title": "FSRS 测试", "summary": "一句话",
        "nodes": [{"id": "a", "label": "甲", "rank": 0}, {"id": "b", "label": "乙", "rank": 1}],
        "edges": [{"from": "a", "to": "b", "label": "导致"}],
        "steps": [{"caption": "第一页", "focus": ["a"], "detail": "甲导致乙，先看甲。", "points": ["甲"]}],
        "quiz": [{"q": "谁导致谁？", "a": "甲导致乙"}]})
    tid = S.save_topic(spec, "FSRS 测试")
    code, out = S.handle_review({"id": tid, "qIndex": 0, "selfScore": 3})
    rec = S.load_topic(tid)
    check("评分后写入 fsrs 状态", isinstance(rec.get("fsrs"), dict) and rec["fsrs"].get("s") > 0, rec.get("fsrs"))
    check("policy 记了算法名", (rec.get("policy") or {}).get("algorithm") == "fsrs", rec.get("policy"))
    check("间隔不小于一天", int(rec.get("intervalDays") or 0) >= 1, rec.get("intervalDays"))
    os.remove(S.topic_path(tid))



if __name__ == "__main__":
    for fn in (t_extract, t_validate_repairs, t_validate_hard_fail, t_roundtrip, t_gates, t_http_gates, t_retry, t_frontend_syntax, t_notes_and_review, t_grading, t_quality, t_settings, t_robustness, t_followup_patch, t_notes_export, t_topic_boundary, t_round_schedule, t_style_pages, t_clarify, t_concepts, t_concept_cleanup, t_concept_orphan, t_course_concept, t_fsrs):
        fn()
    print("\n%d passed, %d failed" % (len(PASS), len(FAIL)))
    sys.exit(1 if FAIL else 0)
