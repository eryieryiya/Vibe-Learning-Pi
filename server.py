#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Vibe-Pi：问一句，AI 边讲边画。
独立应用：python server.py  (或双击 start.bat)，数据存在 ~/.vibe-pi/

设计要点
- 模型只输出「结构化图 + 分页讲稿」的 JSON，SVG 由本地确定性渲染 —— 不让模型写 SVG。
- 每页 step 通过 focus 指定高亮子集，其余元素降透明度，形成「这一页只讲这一处变化」。
"""
import os, re, sys, json, time, uuid, shutil, subprocess, threading, urllib.parse, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import fsrs
import sys as _sys
if _sys.stderr is None:  # pythonw 无控制台，所有日志写入会炸
    _sys.stderr = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'stderr.log'), 'a', encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
# 数据默认放在项目内的 data/（与代码同盘），可用 VIBE_PI_HOME 覆盖
ROOT = os.environ.get("VIBE_PI_HOME") or os.path.join(BASE_DIR, "data")
TOPICS = os.path.join(ROOT, "topics")
os.makedirs(TOPICS, exist_ok=True)

VERSION = "0.2"
START_TIME = time.time()
CORRUPT_DIR = os.path.join(ROOT, "corrupt")
LOG_DIR = os.path.join(ROOT, "logs")
os.makedirs(CORRUPT_DIR, exist_ok=True)
os.makedirs(LOG_DIR, exist_ok=True)

CFG = {
    "provider": os.environ.get("PI_PROVIDER", "opencode-go"),
    "model": os.environ.get("PI_MODEL", "opencode-go/deepseek-v4.1-flash"),
    "timeout": int(os.environ.get("PI_TIMEOUT", "120")),
    "port": int(os.environ.get("PORT", "8770")),
    "host": os.environ.get("HOST", "127.0.0.1"),
    # 评分与核查：用便宜的模型，别烧生成模型的额度
    "grade_model": os.environ.get("PI_GRADE_MODEL", "opencode-go/glm-5.3"),
    "critic_model": os.environ.get("PI_CRITIC_MODEL", "opencode-go/glm-5.3"),
    "grade_timeout": int(os.environ.get("PI_GRADE_TIMEOUT", "30")),
    "quality_mode": os.environ.get("QUALITY_MODE", "review"),   # off | review
    "quality_async": os.environ.get("QUALITY_ASYNC", "1") != "0",
    "pi_concurrency": int(os.environ.get("PI_CONCURRENCY", "2")),
    # 评分主模型慢/挂了就换这个再试一次（实测 flash 判分更稳更快）
    "grade_fallback": os.environ.get("PI_GRADE_FALLBACK", ""),
}
RUBRIC = "v1"   # 评分与核查的尺子版本，写进每条记录

# 文风规则：改编自 KKKKhazix/human-writing（MIT），按「讲解文」调整。
# 原版面向知乎/论坛长帖，这里只保留与「去 AI 腔」直接相关的硬约束。
STYLE_RULES = """
讲法（写 detail 时逐条遵守，它比措辞漂亮更重要）：
- 判断直接从正面说。禁止翻案腔：「不是A，而是B」「不在于A，而在于B」「你以为…其实…」
  「表面…实际…」「与其说…不如说…」。这些句式的变体同样禁止：先否认一个读者没想过的说法，再说出正解（例如「这件事不删记忆，它改的是资源分配」）。直接说正解是什么。
- 句子先交主干：先说谁做了什么、什么导致什么，再补时间、条件、原因。
  一句话里出现三个以上的「的」就重写。
- 长短句要有高低差：十个字的句子可以挨着四十个字的。不要每段都用一句短判断收尾。
- 不用破折号（——、—、–）。冒号只用来引出原话或列公式，
  不要「一句话总结：」「核心是：」这种提示性冒号。
- 不用这些路标词：值得注意的是、需要指出的是、换句话说、本质上、真正的问题在于、
  说白了、先说结论、综上、总而言之、更深一层、还有一层。
- 不用汇报黑话：赋能、抓手、闭环、底层逻辑、颗粒度、生态位、显著提升。
- 同构排比最多两项，第三项换一种说法或者删掉。
- 抽象名词不配具体动词写抒情（时间不会保管细节、焦虑不会显出形状）。
- 讲完就停。结尾不要升华到「理解了这些，你就掌握了……的意义」。
- 具体性是唯一可信来源：每个抽象判断后面跟一个数字、一个条件或一个反例。
  拿不准的地方直接说「这一块不同教材写法略有差别」，不要含糊带过。
"""


# ---------------- 语言规则（所有产出文本生效） ----------------
LANG_RULES = """
语言规则（违反即不合格）：
1. 死物不能用活物的动词。图、表、数据、结构、系统、页面、卡片、节点、箭头、代码、算法、流程、文字，都不能“说、讲、告诉、想、要、负责、邀请、留给、带着、跳出来、跑”。
   反例：这张图告诉你分层怎么来 / 数据想被拆开 / 节点负责记住父级。
   正例：这张图表示分层的来源 / 目录这类数据需要拆分 / 节点记录父级的引用。
   判断法：把主语换成石头，句子还成立吗；不成立就改写。
2. 不用口语和网络腔。禁用：咱、别急、挺、其实吧、说白了、搞、弄、整、咋、啥、嘛、呀、呗、一点儿、你看、你懂的。
3. 不用“得”字。需要“必须、需要、要”；“得先”写“必须先”；“得出”写“由此可知”。
4. 不写感叹号；不用“不得不说”“值得注意的是”“让我们”。
5. 主语优先给具体对象，不要用“我们”“大家”开头。
"""


SYSTEM = """你是一位边讲边画的老师。学生问一个概念，你要把它画成一张图，并分几页讲清楚。

只输出一个 JSON 对象，放在 ```json 代码块里，不要有任何其他文字。结构：

{
  "title": "不超过 16 字的标题",
  "summary": "一句话总结，不超过 40 字",
  "tags": ["学科", "主题"],
  "nodes": [
    {"id": "a", "label": "术语（图上显示，不超过 10 字）", "plain": "大白话（不超过 14 字）",
     "rank": 0, "order": 0, "tone": "main"}
  ],
  "edges": [
    {"from": "a", "to": "b", "label": "关系（不超过 8 字，可为空）"}
  ],
  "steps": [
    {"caption": "这一页的一句话小结，不超过 40 字",
     "focus": ["a", "b"],
     "detail": "这一页的完整讲解，150-320 字，3-5 句：先说这里发生了什么，再说为什么会这样，最后说它推出什么。",
     "points": ["要点短语，不超过 20 字", "第二个要点"]}
  ],
  "quiz": [
    {"q": "自测问题，不超过 40 字", "a": "参考答案，60-150 字，直接作答不要客套"}
  ],
  "unsure": [
    {"page": 1, "text": "你不确定的地方，一句话说清（没有就给空数组）"}
  ]
}

关于排布（重要，图的坐标系由程序生成，你只负责层级）：
- rank 是「第几列」，从 0 开始，从左往右读。同一阶段/同一层的东西给同一个 rank。
- order 是「同一列里从上到下的次序」，从 0 开始。
- 全图 2-6 列（rank 最大值不超过 5），每列 1-4 个节点。
- 连线只能连接**相邻两列**（rank 相差不超过 1），尽量从左指向右。
  确实需要跨列时不要直接连，中间补一个节点——跨列线会绕开中间的方框，读起来像走错路。
  只允许少量同列连线，不要反向连线。
- 同一列里的节点应该是「同一层级」的东西：比如并列的输入、并列的产物、并列的步骤。
- 不要把一条链子全塞进一列；也不要一列只有一个节点却排了六列。

硬性规则：
1. nodes 3-8 个，edges 2-10 条，steps 2-6 页。id 用简短英文/拼音。
2. edges 的 from/to 必须是已存在的 node id；不做自环。
3. 每一页的 focus 列出这一页要讲、要高亮的节点 id（1-4 个），必须覆盖全部节点至少一次。
4. **页数由内容决定，不要凑数**：
   - 单一机制、一个问题一问就清 → 2 页（讲它是什么 + 为什么会这样）
   - 一条因果链（A 导致 B，B 导致 C）→ 3 页
   - 有两条分支或三个阶段 → 4 页
   - 三步以上的流程或多因素叠加 → 5–6 页
   判断标准：**一页只有一个"变化"**。如果两页在讲同一件事，合并；如果一页塞了两件事，拆开。
   不要因为"看起来该有四页"就硬拆，也不要为了显得完整而加一页总结。
5. 节点数按讲解需要定，2–9 个，不要为了凑页数硬加节点。第一页的 focus 必须包含至少一对
   **彼此有连线**的节点，否则开篇只剩几个孤立的框。
6. 全部中文；不要在 label/plain 里使用换行、括号注释或 Markdown。
7. tone 可选：main（核心）、input（输入/起因）、output（结果）、warn（易错点）。
8. **detail 是正文，不许省略**；可以用 Markdown（粗体、列表、小表格），数学表达一律用 LaTeX：
   行内 `$...$`，独立成行用 `$$...$$`（例如 $I \\propto 1/\\lambda^4$）。不要写成"三次方"这种口语。
   但图上的 label / plain 里不要出现公式，那里只放中文短语。：每页都要有，要讲出因果（"因为…所以…"）、讲出容易搞错的地方，
   不要复述 caption，也不要只列名词。学生只看 detail 就应该懂这一页。
9. points 是 2-4 条能背下来的短句，每条不超过 20 字。
10. tags 给 2-4 个标签：第一个是学科（物理/计算机/生物/数学/历史/生活常识…），
    后面是主题词（如「光学」「网络协议」）。每个不超过 6 字。
11. unsure 最多 2 条：确实拿不准的（例如数值口径不同、学界有分歧、教材写法不一）才写，
    宁可空着也不要凑。这里写的会进入「未决疑点」清单，由人或后续追问去消。

12. quiz 出 3-4 道题，覆盖全篇而不是只考第一页；答案要能直接对照，不要"见上文"。
   问题要问机制（为什么/会怎样），不要问名词定义。

""" + LANG_RULES + STYLE_RULES


# ---------------- 模型调用 ----------------
def pi_cli():
    cands = []
    if os.environ.get("PI_CLI"):
        cands.append(os.environ["PI_CLI"])
    npm = shutil.which("npm") or shutil.which("npm.cmd")
    if npm:
        try:
            prefix = subprocess.run([npm, "prefix", "-g"], capture_output=True, text=True, timeout=8).stdout.strip()
            if prefix:
                cands.append(os.path.join(prefix, "node_modules", "@earendil-works", "pi-coding-agent",
                                          "dist", "bundle", "cli.js"))
        except Exception:
            pass
    node = shutil.which("node")
    if node:
        cands.append(os.path.join(os.path.dirname(node), "node_modules", "@earendil-works",
                                  "pi-coding-agent", "dist", "bundle", "cli.js"))
    for c in cands:
        if c and os.path.isfile(c):
            return c
    return cands[0] if cands else "pi"


# ---------------- 设置：策略参数由用户决定 ----------------
SETTINGS_PATH = os.path.join(ROOT, "settings.json")

DEFAULT_SETTINGS = {
    "review": {
        "firstInterval": {"wrong": 1, "partial": 3, "good": 7},   # 三种表现各自第一次间隔（天）
        "growth": {"partial": 1.2, "good": "ease"},               # 2 分每次乘多少；3 分用难度系数
        "ease": {"start": 2.5, "min": 1.3, "stepPenalty": 0.3, "stepPartial": 0.15},
        "algorithm": "fsrs",                                      # fsrs | sm2
        "retention": 0.9,                                         # FSRS 目标记住概率
        "maxInterval": 60,                                        # 间隔上限（天）
    },
    "grading": {"enabled": True, "model": CFG["grade_model"],
                "timeout": CFG["grade_timeout"], "allowOverride": True},
    "quality": {"mode": CFG.get("quality_mode", "review"),
                "autoRevise": True, "model": CFG["critic_model"]},
    "generate": {"model": CFG["model"], "timeout": CFG["timeout"],
                 "pages": "auto"},   # auto 或 2/3/4/5/6，钉死页数
    # 学习计划：默认 auto（SM-2），其余是自选节奏
    "plan": {
        "mode": "auto",                 # auto | relaxed | steady | dense | custom
        "custom": [1, 3, 7, 15, 30],    # custom 用的间隔序列（天）
        "remindOn": True,
        "remindAt": "08:30",
        "remindDays": "1,2,3,4,5,6,7",  # 1=周一 … 7=周日
    },
}

_RANGES = {
    ("review", "firstInterval", "wrong"): (1, 365),
    ("review", "firstInterval", "partial"): (1, 365),
    ("review", "firstInterval", "good"): (1, 365),
    ("review", "growth", "partial"): (1.0, 3.0),
    ("review", "ease", "start"): (1.3, 3.0),
    ("review", "ease", "min"): (1.0, 2.5),
    ("review", "ease", "stepPenalty"): (0.0, 0.6),
    ("review", "ease", "stepPartial"): (0.0, 0.6),
    ("review", "maxInterval"): (1, 3650),
    ("grading", "timeout"): (5, 180),
    ("generate", "timeout"): (20, 600),
}


def _merge(base, patch):
    for k, v in (patch or {}).items():
        if isinstance(v, dict) and isinstance(base.get(k), dict):
            _merge(base[k], v)
        else:
            base[k] = v
    return base


def load_settings():
    """每次请求现读，改完立刻生效，不用重启。"""
    st = json.loads(json.dumps(DEFAULT_SETTINGS))
    try:
        with open(SETTINGS_PATH, encoding="utf-8") as f:
            _merge(st, json.load(f))
    except FileNotFoundError:
        pass
    except Exception as e:
        sys.stderr.write("[settings-read] %s\n" % err_brief(e))
    return st


def validate_settings(patch):
    """只收认识的键；数值越界夹回区间并提示。"""
    clean, notes = {}, []
    for k, v in (patch or {}).items():
        if k not in DEFAULT_SETTINGS:
            notes.append("忽略未知设置项 " + str(k))
            continue
        if not isinstance(v, dict) and not isinstance(v, bool):
            notes.append("%s 应该是对象" % k)
            continue
        clean[k] = {}
        for kk, vv in (v or {}).items():
            if kk not in DEFAULT_SETTINGS[k]:
                notes.append("忽略 %s.%s" % (k, kk))
                continue
            if isinstance(DEFAULT_SETTINGS[k][kk], dict):
                clean[k][kk] = {}
                for k3, v3 in (vv or {}).items():
                    if k3 not in DEFAULT_SETTINGS[k][kk]:
                        notes.append("忽略 %s.%s.%s" % (k, kk, k3))
                        continue
                    clean[k][kk][k3] = v3
                continue
            rng = _RANGES.get((k, kk))
            if rng:
                try:
                    n = float(vv)
                except (TypeError, ValueError):
                    notes.append("%s.%s 不是数字，已忽略" % (k, kk))
                    continue
                if not (rng[0] <= n <= rng[1]):
                    notes.append("%s.%s 需在 %s–%s，已夹回" % (k, kk, rng[0], rng[1]))
                    n = min(rng[1], max(rng[0], n))
                if rng[0] == int(rng[0]) and rng[1] == int(rng[1]) and float(n).is_integer():
                    n = int(n)
                clean[k][kk] = n
            elif isinstance(DEFAULT_SETTINGS[k][kk], bool):
                clean[k][kk] = bool(vv)
            else:
                clean[k][kk] = str(vv)[:120]
    return clean, notes


def save_settings(patch):
    st = load_settings()
    clean, notes = validate_settings(patch)
    _merge(st, clean)
    with open(SETTINGS_PATH, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=1)
    return st, notes


PLAN_PRESETS = {
    "relaxed": [3, 7, 16, 35, 60],
    "steady": [1, 3, 7, 15, 30, 60],
    "dense": [1, 2, 4, 8, 16, 32],
}


def plan_sequence(mode, custom=None):
    if mode == "custom":
        seq = []
        for x in (custom or []):
            try:
                v = int(x)
            except (TypeError, ValueError):
                continue
            if v > 0:
                seq.append(v)
        return seq or [1, 3, 7, 15, 30]
    return list(PLAN_PRESETS.get(mode) or PLAN_PRESETS["steady"])


def next_interval(score, prev, ef, st):
    """按用户设定的策略算下次间隔与新的难度系数。

    plan.mode != auto 时走「自选节奏」：按第几次复习取固定序列，
    忘了（<=1 分）退回上一档，而不是继续拉长。
    """
    plan = st.get("plan") or {}
    mode = (plan.get("mode") or "auto").strip()
    if mode and mode != "auto":
        seq = plan_sequence(mode, plan.get("custom"))
        idx = max(0, int(st.get("_reviewCount") or 0))
        if score <= 1:
            days = seq[max(0, idx - 1)]
            ef = max(st["review"]["ease"]["min"], ef - st["review"]["ease"]["stepPenalty"])
        else:
            days = seq[min(idx, len(seq) - 1)]
        return min(st["review"]["maxInterval"], max(1, days)), round(ef, 2)

    r = st["review"]
    fi, ease = r["firstInterval"], r["ease"]
    if score <= 1:
        days = fi["wrong"]
        ef = max(ease["min"], ef - (ease["stepPenalty"] + 0.05 if score == 0 else ease["stepPenalty"]))
    elif score == 2:
        days = max(fi["partial"], round(prev * r["growth"]["partial"])) if prev else fi["partial"]
        ef = max(ease["min"], ef - ease["stepPartial"])
    else:
        days = max(fi["good"], round(prev * ef)) if prev else fi["good"]
    return min(r["maxInterval"], max(1, days)), round(ef, 2)


# ---------------- 请求闸门（防跨站触发） ----------------
def ct_is_json(ct):
    """只接受 application/json（允许带 charset），其余一律拒。"""
    if not ct:
        return False
    return ct.split(";")[0].strip().lower() == "application/json"


def origin_ok(origin):
    """浏览器跨站请求必带 Origin；只放行本机来源，命令行工具（无 Origin）放行。"""
    if not origin:
        return True
    try:
        host = urllib.parse.urlparse(origin).hostname or ""
    except Exception:
        return False
    return host in ("127.0.0.1", "localhost", "::1")




def err_brief(e):
    """日志里只写错误类型与头 120 字，绝不把提示词/用户答案打出去。"""
    name = type(e).__name__
    msg = str(e).replace("\n", " ")[:120]
    return "%s: %s" % (name, msg)



def page_hint():
    """用户钉死页数时，追加一句硬约束；auto 则什么都不加。"""
    try:
        pages = load_settings()["generate"].get("pages", "auto")
    except Exception:
        pages = "auto"
    if pages in ("auto", None, "", 0):
        return ""
    try:
        n = int(pages)
    except (TypeError, ValueError):
        return ""
    if not (2 <= n <= 6):
        return ""
    return ("\n\n【本次硬性要求】正好输出 %d 页，steps 数组长度必须是 %d。"
            "其余内容（节点、连线、要点、自测）照常，不要因为页数变化而删减讲解深度。" % (n, n))


def call_pi(question, note=None, system=None, model=None, timeout=None):
    if system is None:
        system = SYSTEM + page_hint()
    prompt = question if not note else question + "\n\n" + note
    args = [shutil.which("node") or "node", pi_cli(), "-p",
            "--provider", CFG["provider"], "--model", model or CFG["model"],
            "--mode", "json", "--no-tools", "--no-extensions", "--no-skills",
            "--no-context-files", "--no-prompt-templates", "--thinking", "off",
            "--no-session", "--system-prompt", system, "--", prompt]
    p = subprocess.run(args, capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=timeout or CFG["timeout"])
    text, err = "", None
    for line in (p.stdout or "").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            ev = json.loads(line)
        except Exception:
            continue
        if ev.get("type") == "message_end":
            m = ev.get("message", {})
            if m.get("role") == "assistant":
                if m.get("errorMessage"):
                    err = m["errorMessage"]
                for c in (m.get("content") or []):
                    if c.get("type") == "text":
                        text += c.get("text", "")
    if not text:
        raise RuntimeError((err or (p.stderr or "")[:400] or "empty reply").strip())
    return text


FOLLOWUP_SYSTEM = """学生已经看过一张讲解图，现在提出追问。你的任务是把图**长出来**，不是重画。

只输出一个 JSON，放在 ```json 代码块里：
{
  "addNodes":   [{"id":"短英文id","label":"不超过 10 字","plain":"不超过 14 字","rank":3,"tone":"main"}],
  "addEdges":   [{"from":"已有的节点id","to":"新节点id","label":"不超过 8 字"}],
  "addSteps":   [{"caption":"不超过 40 字","focus":["a","b"],"detail":"150-320 字","points":["要点"]}],
  "updateNodes": [{"id":"旧id","label":"新标签","plain":"新解释","reason":"为什么改"}],
  "updateSteps": [{"index":0,"detail":"改后的正文","reason":"为什么改"}],
  "outOfScope": false,
  "note": "一句话说明这次加了什么"
}

硬性规则：
1. **只增不改结构**：不许删节点、不许删连线、不许删页。改文字可以（updateNodes/updateSteps），改结构不行。
2. addNodes 最多 3 个，addSteps 最多 3 页。只补这次追问真正需要的东西。
3. 新节点要落在合适的位置：rank 是第几列，接在被追问的那个概念之后；与已有节点连线，别悬空。
4. 新页的 focus 只写这次新增或本轮重点的节点。
5. 如果追问只是问细节、不需要动图：addNodes 与 addSteps 都给空数组，把答案写进 note 的 detail 字段
   （此时额外输出 "chatDetail": "150-320 字的文字回答"），不要为了有东西而硬加节点。
6. 如果追问超出这张图的范围（换了一个主题）：输出 {"outOfScope": true, "note": "为什么超出"}，别硬画。
7. 如果新问题证明旧内容有错：用 updateSteps 改那一页，并在 reason 里写清依据；不要只在末尾追加"更正"。
8. 正文同样允许 Markdown 与 $LaTeX$；图上的 label 里不许有公式。
9. tone：main（核心）/ input（起因）/ output（结果）/ warn（易错点）。""" + LANG_RULES + "\n\n" + STYLE_RULES


GRADE_SYSTEM = """你是评分员。判断学生对一道概念题的回答有没有说清机制。

只输出一个 JSON，放在 ```json 代码块里：
{"score": 0, "verdict": "错|部分|对|偏题", "covered": ["答到的关键点"],
 "missing": ["该答没答的关键点，最多 3 条"], "correction": "一句话指出最关键的错，没有就空字符串"}

判定线（严格执行）：
3 = 核心机制说对、无事实错误。措辞不同、术语不准、顺序不同，都给 3。
2 = 方向对，但漏掉一个关键环节（例如只说"斜射更冷"，没说能量摊薄）。
1 = 只重复名词或结论，机制说错或者空转。
0 = 与问题无关、答非所问。

硬规则：
- 学生答得比参考答案更详细但正确 → 必须 3 分，不许因为"不像参考答案"扣分。
- 只判机制，不判表达、错别字、篇幅。
- 每条扣分必须落到 missing 或 correction 里的具体一句，不许只给分数。
- 同义表达算对（"地轴歪" ≈ "自转轴倾斜"，"热得少" ≈ "单位面积得热低"）。

示例：
[例 1] 问：为什么会有四季？参考：地轴倾斜方向固定，公转时太阳高度与昼长周期变化。
学生答：因为地球绕着太阳转的时候，北半球有时朝太阳、有时背对太阳，晒到的角度和时长都在变，所以有四季。
→ {"score": 3, "verdict": "对", "covered": ["地轴倾斜", "太阳高度与昼长变化"], "missing": [], "correction": ""}

[例 2] 问：为什么会有四季？参考：同上。
学生答：因为地球离太阳有远有近，近了就热，远了就冷。
→ {"score": 1, "verdict": "错", "covered": [], "missing": ["地轴倾斜", "太阳高度与昼长变化"],
 "correction": "四季主因是地轴倾斜导致的太阳高度与昼长变化，不是日地距离（全年只差约 3%）"}

[例 3] 问：为什么会有四季？参考：同上。
学生答：因为地轴是斜的，所以太阳照得不一样。
→ {"score": 2, "verdict": "部分", "covered": ["地轴倾斜"], "missing": ["太阳高度随公转变化", "昼长变化"],
 "correction": "说了倾斜但没说出倾斜如何转化为得热差异"}"""


def detail_context(spec):
    """把所有页的 detail 拼起来给评分员当上下文（截断，够用就行）。"""
    parts = []
    for i, st in enumerate((spec or {}).get("steps") or [], 1):
        d = (st.get("detail") or "").strip()
        if d:
            parts.append("第%d页：%s" % (i, d))
    return ("\n".join(parts) or (spec or {}).get("summary") or "")[:1600]


def _norm_grade(data):
    try:
        score = int(round(float(data.get("score"))))
    except (TypeError, ValueError):
        return None
    score = max(0, min(3, score))
    def strs(key, cap=3, width=60):
        out = []
        for x in (data.get(key) or [])[:cap]:
            x = str(x).strip()[:width]
            if x:
                out.append(x)
        return out
    return {
        "score": score,
        "verdict": str(data.get("verdict") or "")[:8],
        "covered": strs("covered", 4),
        "missing": strs("missing", 3),
        "correction": str(data.get("correction") or "")[:160],
    }


def grade_answer(question, ref, context, answer):
    """返回评分 dict；模型不可用/超时/输出不可解析 → None（上层降级到自评）。"""
    st = load_settings()
    if not st["grading"]["enabled"]:
        return None
    if not (answer or "").strip():
        return {"score": 0, "verdict": "空白", "covered": [], "missing": [],
                "correction": "没有作答", "model": "rule", "rubric": RUBRIC, "elapsed": 0.0}
    prompt = ("问题：" + question + "\n\n参考答案：" + ref +
              "\n\n相关讲解（供你判断用，不必全部覆盖）：\n" + context +
              "\n\n学生答案：" + answer.strip())
    t0 = time.time()
    fallback = CFG.get("grade_fallback") or st["generate"]["model"]
    models = [st["grading"]["model"]]
    if fallback and fallback != models[0]:
        models.append(fallback)
    for i, model in enumerate(models):
        try:
            raw = call_pi(prompt, system=GRADE_SYSTEM, model=model,
                          timeout=int(st["grading"]["timeout"]))
            out = _norm_grade(extract_json(raw))
        except Exception as e:
            sys.stderr.write("[grade-fail %s] %s\n" % (model, err_brief(e)))
            continue
        if not out:
            continue
        out.update({"model": model, "rubric": RUBRIC, "fallback": i > 0,
                    "elapsed": round(time.time() - t0, 1)})
        if i > 0:
            sys.stderr.write("[grade-fallback] 主模型失败，改用 %s\n" % model)
        return out
    return None


CRITIC_SYSTEM = """你是审查员。给你一节讲解的正文（按页）与自测题，作者不在场，也不要揣测作者意图。

只输出一个 JSON，放在 ```json 代码块里：
{"issues": [{"page": 2, "level": "fact|logic|vague|offtopic", "quote": "原文片段（不超过 30 字）",
             "problem": "一句话说清错在哪", "fix": "一句话说清怎么改"}],
 "verdict": "pass|revise",
 "scores": {"accuracy": 1-5, "depth": 1-5, "clarity": 1-5}}

分级定义（严格按定义，不许升级也不许降级）：
fact    = 事实错误、数值错误、因果方向说反、把甲的作用说成乙的。必须阻断。
logic   = 页与页之间跳跃、结论先于前提、前后自相矛盾。必须阻断。
vague   = 只有名词堆砌、没有讲出机制（但不算错）。只记录。
offtopic= 讲的内容不是在回答这个问题。必须阻断。

硬规则：
- 最多 5 条，按严重程度排序；没有问题就返回空数组和 pass。
- 不许夸奖、不许复述原文、不许提"更生动""更通俗"这类风格意见。
- 每条必须给 quote 原文片段，拿不到原文片段的意见视为无效。
- 你看不到图，不要评价排版、配色、节点位置。
- 审的是"讲得对不对"，不是"写得好不好"。"""

REVISE_SYSTEM = """你是修订者。给你一节讲解的原文和审查意见，只改被点名的页。

只输出一个 JSON，放在 ```json 代码块里：
{"pages": [{"page": 2, "detail": "修订后的正文", "points": ["要点一", "要点二"]}]}

规则：
- 只输出被点名的页，其他页一个字都不要出现。
- 篇幅保持 150-320 字，风格与原文一致。
- 只修审查指出的问题，不顺手重写，不新增章节。
- points 保持 2-4 条，每条不超过 20 字。""" + LANG_RULES + "\n\n" + STYLE_RULES

BLOCKING = ("fact", "logic", "offtopic")


def _norm_issues(data, page_count):
    out = []
    for it in (data.get("issues") or [])[:5]:
        if not isinstance(it, dict):
            continue
        lvl = str(it.get("level") or "").strip().lower()
        if lvl not in ("fact", "logic", "vague", "offtopic"):
            lvl = "vague"
        try:
            page = int(it.get("page") or 0)
        except (TypeError, ValueError):
            page = 0
        page = max(1, min(page_count or 1, page))
        quote = str(it.get("quote") or "").strip()[:40]
        problem = str(it.get("problem") or "").strip()[:80]
        if not problem or not quote:
            continue
        out.append({"page": page, "level": lvl, "quote": quote,
                    "problem": problem, "fix": str(it.get("fix") or "").strip()[:80]})
    sc = data.get("scores") or {}
    def num(k):
        try:
            return max(1, min(5, int(round(float(sc.get(k))))))
        except (TypeError, ValueError):
            return None
    scores = {k: num(k) for k in ("accuracy", "depth", "clarity")}
    verdict = "revise" if any(i["level"] in BLOCKING for i in out) else "pass"
    return out, verdict, scores


def critic_review(spec, question, model=None):
    """独立调用：只给问题与文字，不给图、不给生成过程。"""
    payload = {
        "question": question,
        "summary": spec.get("summary"),
        "pages": [{"page": i + 1, "caption": st.get("caption"), "detail": st.get("detail"),
                   "points": st.get("points")} for i, st in enumerate(spec.get("steps") or [])],
        "quiz": spec.get("quiz"),
    }
    mdl = model or load_settings()["quality"]["model"]
    raw = call_pi("待审内容如下（JSON）：\n" + json.dumps(payload, ensure_ascii=False),
                  system=CRITIC_SYSTEM, model=mdl, timeout=90)
    data = extract_json(raw)
    issues, verdict, scores = _norm_issues(data, len(spec.get("steps") or []))
    return {"issues": issues, "verdict": verdict, "scores": scores,
            "model": mdl, "rubric": RUBRIC}


def revise_details(spec, issues, question):
    """只改被点名的页，返回 [{page, detail, points}]。"""
    pages = sorted({i["page"] for i in issues if i["level"] in BLOCKING})
    if not pages:
        return []
    steps = spec.get("steps") or []
    payload = {
        "question": question,
        "pages": [{"page": pg, "caption": (steps[pg - 1] or {}).get("caption"),
                   "detail": (steps[pg - 1] or {}).get("detail"),
                   "points": (steps[pg - 1] or {}).get("points")}
                  for pg in pages if 0 < pg <= len(steps)],
        "issues": [i for i in issues if i["level"] in BLOCKING],
    }
    raw = call_pi("原文与审查意见如下（JSON）：\n" + json.dumps(payload, ensure_ascii=False),
                  system=REVISE_SYSTEM, model=CFG["model"], timeout=CFG["timeout"])
    data = extract_json(raw)
    out = []
    for it in data.get("pages") or []:
        try:
            pg = int(it.get("page"))
        except (TypeError, ValueError):
            continue
        detail = str(it.get("detail") or "").strip()
        if not detail or not (0 < pg <= len(steps)):
            continue
        pts = [str(x).strip()[:40] for x in (it.get("points") or []) if str(x).strip()][:5]
        out.append({"page": pg, "detail": detail[:900], "points": pts})
    return out


_PI_GATE = threading.Semaphore(max(1, int(CFG.get("pi_concurrency", 2))))
_LOCKS = [threading.Lock() for _ in range(32)]


def lock_for(tid):
    return _LOCKS[hash(tid) % 32]


def _set_quality(tid, **fields):
    with lock_for(tid):
        rec = load_topic(tid)
        if not rec:
            return None
        q = rec.get("quality") or {}
        q.update(fields)
        q["at"] = time.time()
        rec["quality"] = q
        write_rec(rec)
        return rec


def quality_job(tid, question):
    """后台任务：核查 → 需要就修订一轮 → 落状态。任何失败都落 failed，不停在 pending。"""
    try:
        rec = load_topic(tid)
        if not rec:
            return
        spec = rec.get("spec") or {}
        st = load_settings()
        with _PI_GATE:
            res = critic_review(spec, question, st["quality"]["model"])
        blocking = [i for i in res["issues"] if i["level"] in BLOCKING]
        revised = False
        if blocking and st["quality"]["autoRevise"]:
            try:
                with _PI_GATE:
                    fixes = revise_details(spec, blocking, question)
                if fixes:
                    with lock_for(tid):
                        rec2 = load_topic(tid)
                        if rec2:
                            steps = (rec2.get("spec") or {}).get("steps") or []
                            for f in fixes:
                                st = steps[f["page"] - 1]
                                st["detail"] = f["detail"]
                                if f["points"]:
                                    st["points"] = f["points"]
                            write_rec(rec2)
                    revised = True
            except Exception as e:
                sys.stderr.write("[revise-fail] %s\n" % err_brief(e))
        try:
            for it in res["issues"]:
                if it.get("level") in ("fact", "vague"):
                    add_doubt(tid, "%s：%s" % (it.get("level"), str(it.get("detail") or it.get("quote") or "")[:120]),
                              source="critic", page=it.get("page"))
        except Exception as e:
            sys.stderr.write("[doubt-critic] %s\n" % err_brief(e))
        _set_quality(tid, status="revise" if blocking else "pass",
                     verdict=res["verdict"], issues=res["issues"], scores=res["scores"],
                     criticModel=res["model"], rubric=res["rubric"], revised=revised)
        sys.stderr.write("[quality] %s -> %s (%d issues, revised=%s)\n"
                         % (tid, "revise" if blocking else "pass", len(res["issues"]), revised))
    except Exception as e:
        sys.stderr.write("[quality-fail] %s %s\n" % (tid, err_brief(e)))
        _set_quality(tid, status="failed", error=str(e)[:200])


def start_quality(tid, question, spec):
    st = load_settings()
    if st["quality"]["mode"] == "off":
        return
    _set_quality(tid, status="pending", issues=[], scores={})
    if CFG.get("quality_async", True):
        threading.Thread(target=quality_job, args=(tid, question), daemon=True).start()
    else:
        quality_job(tid, question)


# ---------------- 文风自检 ----------------
STYLE_BANS = (
    (r"不是[^。；\n]{2,24}而是", "翻案腔（不是…而是）"),
    (r"不在于[^。；\n]{2,24}而在于", "翻案腔（不在于…而在于）"),
    (r"你以为[^。；\n]{2,24}其实", "翻案腔（你以为…其实）"),
    (r"表面[^。；\n]{2,24}实际", "翻案腔（表面…实际）"),
    (r"与其说[^。；\n]{2,24}不如说", "翻案腔（与其说…不如说）"),
    (r"不是[^。；\n]{1,24}[，,]?\s*(?:而是|是)", "翻案腔变体（不是A，是B）"),
    (r"不[删改变增减][^。；\n]{0,12}[，,]\s*(?:它|这|那)", "翻案腔变体（不X，它改的是Y）"),
)
STYLE_WORDS = ("值得注意的是", "需要指出的是", "换句话说", "本质上", "真正的问题在于",
               "说白了", "先说结论", "综上所述", "总而言之", "更深一层", "还有一层",
               "赋能", "抓手", "底层逻辑", "颗粒度", "生态位", "显著提升", "让我们")
STYLE_DASHES = ("——", "—", "–")


LIFELESS = ("图表", "图", "数据", "节点", "系统", "卡片", "代码", "算法", "流程", "文字")
ALIVE_VERBS = ("告诉", "负责", "邀请", "留给", "带着", "说话", "想", "讲")


def lang_lint(text):
    """语言红线：死物拟人、口语词、得(děi)。返回 [(类型, 片段)]。"""
    if not text:
        return []
    out = []
    pat = "(?:%s)[^。；\n]{0,4}?(?:%s)" % ("|".join(LIFELESS), "|".join(ALIVE_VERBS))
    for m in re.finditer(pat, text):
        out.append(("死物拟人", m.group()[:24]))
    for w in ("咱", "别急", "其实吧", "说白了", "搞定", "弄", "咋", "啥", "嘛", "呀", "呗", "一点儿", "你看", "你懂的"):
        if w in text:
            out.append(("口语", w))
    for m in re.finditer(r"得(?=先|靠|用|看|想|要|学|做|加|改|拆|算|认|跑|写|讲|记|把)", text):
        out.append(("得(děi)", m.group()))
    for m in re.finditer(r"得(?!出|到|分|知|以|体|益|当|罪|失|手|了)", text):
        out.append(("得字", m.group()))
    return out


def style_hits(text):
    """返回 [(类型, 命中片段)]。用来判断这段中文像不像模型写的。"""
    if not text:
        return []
    hits = list(lang_lint(text))
    for pat, label in STYLE_BANS:
        for m in re.finditer(pat, text):
            hits.append((label, m.group()[:26]))
    for w in STYLE_WORDS:
        if w in text:
            hits.append(("路标词/黑话", w))
    for ch in STYLE_DASHES:
        if ch in text:
            hits.append(("破折号", ch))
    for m in re.finditer(r"(总结|核心|一句话)[^。\n]{0,6}[:：]", text):
        hits.append(("提示性冒号", m.group()[:18]))
    # 三项以上同构排比：同一句里三个分句用同一个开头
    for sent in re.finditer(r"[^。！？\n]{12,}", text):
        clauses = [c.strip() for c in re.split(r"[，、；]", sent.group()) if c.strip()]
        if len(clauses) >= 3 and len({c[:2] for c in clauses if len(c) >= 2}) == 1:
            hits.append(("三项排比", sent.group()[:26]))
    return hits


def step_style_hits(step):
    """单页的文风命中：只看这页自己的 detail 与要点。"""
    text = (step.get("detail") or "") + "\n" + "\n".join(step.get("points") or [])
    return style_hits(text)


def spec_style_hits(spec):
    parts = [spec.get("title") or "", spec.get("summary") or ""]
    for st in spec.get("steps") or []:
        parts.append(st.get("detail") or "")
        parts.extend(st.get("points") or [])
    for q in spec.get("quiz") or []:
        parts.append(q.get("a") or "")
    return style_hits("\n".join(parts))


STYLE_FIX_SYSTEM = """你是文字编辑。只改文风，不改事实、结构、术语和公式。
把模型腔改成正常中文：判断直接说，句子先给主干，长短句错开，
删掉破折号、提示性冒号、路标词与黑话，三项排比砍到两项。
字数与原来相当，保持 LaTeX 公式与 Markdown 原样。
只输出一个 JSON 对象，放在 ```json 代码块里：{"details": ["改好的第 1 段", "改好的第 2 段"]}，
条数与输入完全一致，不要输出别的解释。""" + LANG_RULES


def soften_style(spec):
    """命中较多时，只重写**命中的那几页** detail，结构一律不动。失败就保留原样。

    2026-12-08 改动：以前是把全部页一次性重发，命中不足还会再来一轮（最多两次模型调用）。
    实际额外成本是一整轮生成那么长。现在只发改命中页、且只改一轮；剩下的命中原样记账，
    交给「润色」按钮人工决定，不再自动多烧一次调用。
    """
    hits = spec_style_hits(spec)
    steps = spec.get("steps") or []
    hit_idx = [i for i, st in enumerate(steps) if step_style_hits(st)]
    must = any(h[0] in ("死物拟人", "得(děi)", "口语") for h in hits)
    if (len(hits) < 4 and not must) or not hit_idx:
        spec["style"] = {"hits": len(hits), "items": [h[0] for h in hits][:6], "fixed": False,
                         "pages": hit_idx}
        return spec
    try:
        _rewrite_details(spec, "", hit_idx)
    except Exception as e:
        sys.stderr.write("[style-fail] %s\n" % err_brief(e))
        spec["style"] = {"hits": len(hits), "before": len(hits), "items": [h[0] for h in hits][:6],
                         "fixed": False, "pages": hit_idx, "error": err_brief(e)}
        return spec
    now = spec_style_hits(spec)
    left = [i for i, st in enumerate(steps) if step_style_hits(st)]
    spec["style"] = {"hits": len(now), "before": len(hits),
                     "items": [h[0] for h in now][:6], "fixed": True,
                     "pages": hit_idx, "rewrittenPages": len(hit_idx),
                     "unfixedPages": len(left), "passes": 1}
    sys.stderr.write("[style] 改写 %d -> %d 处（页 %s）\n" % (len(hits), len(now), hit_idx))
    return spec


def ask_model(question):
    """生成 → 解析 → 校验。硬失败（解析不了/节点太少）时，把错误回喂重试一次。

    注意：只在硬失败时重试；坐标越界这类毛病由 validate() 本地修，不值得多花一次生成。
    返回 (spec, warnings, attempts)。
    """
    raw = call_pi(question)
    try:
        spec, warn = validate(extract_json(raw))
        return soften_style(spec), warn, 1
    except Exception as first_err:
        note = ("你上一次的输出无法被程序使用（%s）。请重新只输出一个合法 JSON 对象，"
                "放在 ```json 代码块里，不要任何解释文字。节点 3-8 个，每页 focus 非空。" % str(first_err)[:160])
        raw2 = call_pi(question, note)
        spec, warn = validate(extract_json(raw2))
        return soften_style(spec), warn, 2



# ---------------- 图上节点的定义与角色 ----------------
NODE_SYS = """你在给一张讲解图上的某个节点写注释。读者刚点开这个方框，想知道两件事。

只输出 JSON：{"define": "它是什么，一句话，不要同义反复", "role": "它在这张图里承担什么角色"}

写法：
- define 60-110 字，先给一句能独立看懂的解释，再补一个具体例子或数量级。
- role 60-110 字，说清它由谁引出、又推出什么；如果删掉它，这段推理会断在哪。
- 不要复述图的排版，不要写「本图展示了」这类话。
""" + LANG_RULES


def _as_list(v):
    if isinstance(v, list):
        return [str(x) for x in v]
    if isinstance(v, str):
        return [v]
    return []


def handle_node_note(b):
    """返回单个节点的定义与在图中的角色；结果缓存在节点里。"""
    rid = str(b.get("id") or "")
    rec = load_topic(rid)
    is_course = False
    if not rec:
        rec = load_course(rid)
        is_course = bool(rec)
    if not rec:
        return 404, {"error": "no such topic"}
    nid = str(b.get("nodeId") or "")
    spec = rec.get("spec") or {}
    if not spec.get("nodes"):
        spec = {"title": rec.get("title"), "summary": rec.get("goal") or rec.get("summary"),
                "nodes": rec.get("nodes") or [], "edges": rec.get("edges") or [], "steps": []}
    node = next((n for n in (spec.get("nodes") or []) if n.get("id") == nid), None)
    if not node:
        return 404, {"error": "no such node"}
    if isinstance(node.get("note"), dict) and node["note"].get("define"):
        return 200, {"ok": True, "node": node, "cached": True}

    labels = {n["id"]: n.get("label") for n in spec.get("nodes") or []}
    ins = [labels.get(e.get("from"), "") + ("（" + e["label"] + "）" if e.get("label") else "")
           for e in spec.get("edges") or [] if e.get("to") == nid]
    outs = [labels.get(e.get("to"), "") + ("（" + e["label"] + "）" if e.get("label") else "")
            for e in spec.get("edges") or [] if e.get("from") == nid]
    page = next((i for i, st in enumerate(spec.get("steps") or []) if nid in _as_list(st.get("focus"))), None)
    ctx = ""
    if page is not None:
        st = spec["steps"][page]
        ctx = "\n它出现在第 %d 页，那一页的小结是：%s\n那一页的正文开头：%s" % (
            page + 1, st.get("caption") or "", (st.get("detail") or "")[:220])

    ask = ("这张图讲的是《%s》，一句话概括：%s。\n"
           "现在要注释的节点是「%s」，图上给的大白话是「%s」。\n"
           "它的上游：%s\n它的下游：%s%s") % (
        spec.get("title") or "", spec.get("summary") or "",
        node.get("label") or "", node.get("plain") or "",
        "、".join([x for x in ins if x]) or "无（起点）",
        "、".join([x for x in outs if x]) or "无（终点）", ctx)
    try:
        raw = call_pi(ask, system=NODE_SYS, timeout=45)
        data = extract_json(raw)
        define = str(data.get("define") or "").strip()[:400]
        role = str(data.get("role") or "").strip()[:400]
    except Exception as e:
        sys.stderr.write("[node-note] %s\n" % err_brief(e))
        return 200, {"ok": False, "message": "模型没给出可用结果，稍后再点一次"}
    if not define:
        return 200, {"ok": False, "message": "模型返回为空"}
    node["note"] = {"define": define, "role": role, "at": time.time()}
    try:
        if is_course:
            atomic_write_json(course_path(rid), rec)
        else:
            write_rec(rec)
    except Exception as e:
        sys.stderr.write("[node-note-save] %s\n" % err_brief(e))
    return 200, {"ok": True, "node": node, "cached": False}


# ---------------- 开讲前先问一两句 ----------------
CLARIFY_SYS = """你是一位备课老师。学生提了一个问题，你要在开讲前确认一两件事，否则容易讲偏。

只输出 JSON：{"questions":[{"q":"问题","options":["候选答案","候选答案"]}]}

规则：
- 最多 2 个问题，通常 1 个就够。
- 问题必须针对这个词的歧义、他要拿它做什么，或者他此刻卡住的位置。
- 不要问「你想了解多深」「你的基础如何」「要几页」这类空话，这些由界面处理。
- 每个问题给 2-3 个候选答案，每条不超过 14 字，要具体、彼此不同。
- 如果这个问题本身没有歧义、直接讲即可，返回 {"questions":[]}。
"""


def handle_clarify(b):
    """返回 1-2 个针对性问题。模型不可用时返回空数组，前端据此直接生成。"""
    q = str(b.get("question") or "").strip()[:300]
    if not q:
        return 400, {"error": "question required"}
    try:
        raw = call_pi(q, system=CLARIFY_SYS, timeout=25)
        data = extract_json(raw)
    except Exception as e:
        sys.stderr.write("[clarify-skip] %s\n" % err_brief(e))
        return 200, {"ok": True, "questions": [], "degraded": True}
    out = []
    for it in (data.get("questions") or [])[:2]:
        if not isinstance(it, dict):
            continue
        text = str(it.get("q") or "").strip()[:80]
        opts = [str(x).strip()[:20] for x in (it.get("options") or []) if str(x).strip()][:3]
        if text:
            out.append({"q": text, "options": opts})
    return 200, {"ok": True, "questions": out}


def compose_answers(question, answers):
    """把学生补答拼进提问。answers 为空时原样返回。"""
    lines = []
    for a in (answers or [])[:3]:
        if not isinstance(a, dict):
            continue
        qq, aa = str(a.get("q") or "").strip()[:80], str(a.get("a") or "").strip()[:200]
        if qq and aa:
            lines.append("- 问：" + qq + "　答：" + aa)
    if not lines:
        return question
    return question + "\n\n【学生补充，按这个讲】\n" + "\n".join(lines)


# ---------------- 结构与校验 ----------------
def extract_json(text):
    m = re.search(r"```json\s*(\{.*?\})\s*```", text, re.S)
    raw = m.group(1) if m else None
    if raw is None:
        i, j = text.find("{"), text.rfind("}")
        raw = text[i:j + 1] if i >= 0 and j > i else text
    return json.loads(raw)


def norm_tone(t):
    return t if t in ("main", "input", "output", "warn") else "main"


def validate(spec):
    """返回 (spec, warnings)。缺字段补默认值；越界坐标夹取；丢弃悬空边。"""
    warn = []
    spec.setdefault("title", "未命名")
    spec.setdefault("summary", "")
    nodes, edges, steps = [], [], []
    seen = set()
    for i, n in enumerate(spec.get("nodes") or []):
        if not isinstance(n, dict):
            continue
        nid = str(n.get("id") or f"n{i + 1}")
        if nid in seen:
            nid = f"{nid}{i}"
        seen.add(nid)
        rec = {
            "id": nid,
            "label": str(n.get("label") or nid)[:24],
            "plain": str(n.get("plain") or "")[:40],
            "tone": norm_tone(n.get("tone")),
        }
        # 层级制（新）；x/y 只为兼容旧记录保留
        try:
            if n.get("rank") is not None:
                rec["rank"] = max(0, min(7, int(float(n["rank"]))))
            if n.get("order") is not None:
                rec["order"] = max(0, min(9, int(float(n["order"]))))
        except (TypeError, ValueError):
            pass
        for k, lo, hi, dflt in (("x", 0.08, 0.92, 0.5), ("y", 0.10, 0.90, 0.5)):
            try:
                rec[k] = min(hi, max(lo, float(n.get(k, dflt))))
            except (TypeError, ValueError):
                rec[k] = dflt
        nodes.append(rec)
    if len(nodes) < 2:
        raise ValueError("图里少于 2 个节点，模型输出不可用")
    ids = {n["id"] for n in nodes}
    for e in spec.get("edges") or []:
        a, b = str(e.get("from") or ""), str(e.get("to") or "")
        if a in ids and b in ids and a != b:
            edges.append({"from": a, "to": b, "label": str(e.get("label") or "")[:16]})
    if not edges:
        warn.append("模型没给出有效连线，已退化为无箭头版本")
    used = set()
    for i, s in enumerate(spec.get("steps") or []):
        if not isinstance(s, dict):
            continue
        focus = [f for f in (s.get("focus") or []) if f in ids][:6]
        if not focus:
            focus = sorted(ids)[:2]
            warn.append(f"第 {i + 1} 页没有有效 focus，已回退为前两个节点")
        used |= set(focus)
        detail = str(s.get("detail") or s.get("explain") or "").strip()
        pts = [str(x).strip()[:40] for x in (s.get("points") or []) if str(x).strip()][:5]
        steps.append({"caption": str(s.get("caption") or "")[:120], "focus": focus,
                      "detail": detail[:900], "points": pts})
    if not steps:
        steps = [{"caption": "整体结构", "focus": sorted(ids)}]
        warn.append("模型没给分页，已退化为单页")
    missing = ids - used
    if missing:
        warn.append("部分节点没有被任何一页高亮：" + "、".join(sorted(missing)))
        steps[-1]["focus"] = sorted(set(steps[-1]["focus"]) | missing)[:8]
    quiz = []
    for q in (spec.get("quiz") or [])[:6]:
        if not isinstance(q, dict):
            continue
        qq = str(q.get("q") or "").strip()
        aa = str(q.get("a") or "").strip()
        if qq and aa:
            quiz.append({"q": qq[:120], "a": aa[:500]})
    if not quiz:
        warn.append("模型没给自测题，本篇暂时无法复盘")
    if not any(st.get("detail") for st in steps):
        warn.append("模型没给逐页详解，只剩小结")
    tags = [str(t).strip()[:12] for t in (spec.get("tags") or []) if str(t).strip()][:6]
    spec.update({"nodes": nodes, "edges": edges, "steps": steps, "quiz": quiz, "tags": tags})
    return spec, warn


# ---------------- 存储 ----------------
def topic_path(tid):
    return os.path.join(TOPICS, tid + ".json")


def save_topic(spec, question):
    tid = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:4]
    now = time.time()
    # 首问也记成 t1，并把这一轮新增的节点/页标上来源
    for n in spec.get("nodes") or []:
        n.setdefault("origin", "t1")
    for st in spec.get("steps") or []:
        st.setdefault("turn", "t1")
    rec = {"v": 2, "id": tid, "question": question, "createdAt": now,
           "updatedAt": now, "tags": spec.get("tags") or [], "spec": spec,
           "turns": [{"id": "t1", "q": question, "at": now, "kind": "initial",
                      "addedNodes": [n["id"] for n in spec.get("nodes") or []],
                      "addedSteps": list(range(len(spec.get("steps") or [])))}],
           "edits": [], "reviews": [], "intervalDays": 0,
           "nextReviewAt": now + 86400, "myNote": ""}
    atomic_write_json(topic_path(tid), rec)
    return tid


# ---------------- 概念层（v4）：概念是最小单元 ----------------
CONCEPTS_DIR = os.path.join(ROOT, "concepts")
os.makedirs(CONCEPTS_DIR, exist_ok=True)


def concept_path(cid):
    return os.path.join(CONCEPTS_DIR, cid + ".json")


def load_concept(cid):
    if not re.fullmatch(r"[0-9a-zA-Z\-]{4,48}", cid or ""):
        return None
    p = concept_path(cid)
    if not os.path.isfile(p):
        return None
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        sys.stderr.write("[concept-corrupt] %s %s\n" % (cid, err_brief(e)))
        return None


def save_concept(rec):
    rec["updatedAt"] = time.time()
    atomic_write_json(concept_path(rec["id"]), rec)
    return rec["id"]


def list_concepts():
    out = []
    for fn in sorted(os.listdir(CONCEPTS_DIR), reverse=True):
        if not fn.endswith(".json"):
            continue
        try:
            c = json.load(open(os.path.join(CONCEPTS_DIR, fn), encoding="utf-8"))
        except Exception:
            continue
        # 内容已被删掉的卡不进地图，避免出现点开就 404 的死框
        tid = c.get("topicId")
        if tid and not os.path.isfile(topic_path(tid)):
            continue
        out.append({"id": c.get("id"), "name": c.get("name"),
                    "oneLine": c.get("oneLine") or "",
                    "topicId": c.get("topicId"),
                    "systems": c.get("systems") or [],
                    "links": c.get("links") or [],
                    "status": c.get("status") or {},
                    "generating": bool(c.get("generating")),
                    "createdAt": c.get("createdAt", 0)})
    return out


def concept_of_topic(tid):
    for fn in os.listdir(CONCEPTS_DIR):
        if not fn.endswith(".json"):
            continue
        try:
            c = json.load(open(os.path.join(CONCEPTS_DIR, fn), encoding="utf-8"))
        except Exception:
            continue
        if c.get("topicId") == tid:
            return c
    return None


def concept_status_of(rec):
    """从话题记录算出概念卡的状态。"""
    spec = rec.get("spec") or {}
    steps = spec.get("steps") or []
    reviews = rec.get("reviews") or []
    last = reviews[-1].get("at") if reviews else 0
    return {"read": sum(1 for s in steps if s.get("detail")),
            "total": len(steps),
            "tests": len(reviews),
            "lastTested": last or 0,
            "nextReviewAt": rec.get("nextReviewAt") or 0,
            "mastered": float(rec.get("intervalDays") or 0) > 7 and len(reviews) >= 2}


def create_concept_from_topic(tid, spec, question):
    """生成完立即建卡：一个概念一张卡，内容暂时指向话题（v4 第一期的过渡）。"""
    existing = concept_of_topic(tid)
    if existing:
        return existing["id"]
    rec = load_topic(tid) or {}
    cid = "c" + tid.replace("-", "")
    card = {
        "id": cid,
        "name": (spec.get("title") or question or "未命名")[:40],
        "aliases": [question[:60]] if question else [],
        "oneLine": (spec.get("summary") or "")[:80],
        "topicId": tid,
        "systems": [],
        "links": [],
        "sources": [],
        "status": concept_status_of(rec),
        "origin": {"question": question or "", "at": time.time()},
        "createdAt": time.time(),
    }
    save_concept(card)
    return cid


def handle_concept_link(b):
    a, z = str(b.get("from") or ""), str(b.get("to") or "")
    if not a or not z or a == z:
        return 400, {"error": "from/to required"}
    ca, cz = load_concept(a), load_concept(z)
    if not ca or not cz:
        return 404, {"error": "no such concept"}
    kind = str(b.get("type") or "related")
    if kind not in ("prereq", "part_of", "related"):
        kind = "related"
    ca.setdefault("links", [])
    ca["links"] = [l for l in ca["links"] if l.get("to") != z]
    ca["links"].append({"to": z, "type": kind,
                        "confidence": float(b.get("confidence") or 1.0),
                        "origin": str(b.get("origin") or "manual")})
    save_concept(ca)
    return 200, {"ok": True, "concept": ca}


def handle_concept_delete(b):
    cid = str(b.get("id") or "")
    c = load_concept(cid)
    if not c:
        return 404, {"error": "no such concept"}
    try:
        os.remove(concept_path(cid))
    except Exception as e:
        sys.stderr.write("[concept-del] %s\n" % err_brief(e))
        return 500, {"error": "删除失败"}
    return 200, {"ok": True}


def handle_concept_unlink(b):
    a, z = str(b.get("from") or ""), str(b.get("to") or "")
    ca = load_concept(a)
    if not ca:
        return 404, {"error": "no such concept"}
    before = len(ca.get("links") or [])
    ca["links"] = [l for l in (ca.get("links") or []) if l.get("to") != z]
    save_concept(ca)
    return 200, {"ok": True, "removed": before - len(ca["links"])}


def list_topics():
    out = []
    for fn in sorted(os.listdir(TOPICS), reverse=True):
        if not fn.endswith(".json"):
            continue
        try:
            rec = json.load(open(os.path.join(TOPICS, fn), encoding="utf-8"))
        except Exception:
            continue
        spec = rec.get("spec") or {}
        out.append({"id": rec.get("id"), "question": rec.get("question", ""),
                    "title": spec.get("title", ""),
                    "steps": len(spec.get("steps") or []),
                    "tags": rec.get("tags") or spec.get("tags") or [],
                    "quality": (rec.get("quality") or {}).get("status"),
                    "due": (rec.get("nextReviewAt") or 0) <= time.time(),
                    "reviews": len(rec.get("reviews") or []),
                    "createdAt": rec.get("createdAt", 0)})
    return out


def load_topic(tid):
    if not re.fullmatch(r"[0-9a-zA-Z\-]{6,40}", tid or ""):
        return None
    p = topic_path(tid)
    if not os.path.isfile(p):
        return None
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        sys.stderr.write("[load-corrupt] %s %s\n" % (tid, err_brief(e)))
        quarantine(p)
        return None


# ---------------- 疑点（doubt） ----------------
DOUBT_SOURCES = ("model", "critic", "quiz", "user", "organize")


def add_doubt(topic_id, text, source="user", page=None, term=""):
    """写入一条疑点。同一篇里同样的文字不重复记。"""
    rec = load_topic(topic_id)
    if not rec or not str(text).strip():
        return None
    doubts = rec.setdefault("doubts", [])
    txt = str(text).strip()[:200]
    if any(d.get("text") == txt and d.get("status") in ("open", "investigating") for d in doubts):
        return None
    d = {"id": "d" + uuid.uuid4().hex[:8], "text": txt,
         "source": source if source in DOUBT_SOURCES else "user",
         "page": page, "term": term, "status": "open",
         "at": time.time(), "resolution": "", "by": "auto" if source != "user" else "user"}
    doubts.append(d)
    write_rec(rec)
    return d


def collect_doubts(status=None, limit=200):
    """跨话题汇总疑点，按时间倒序。"""
    out = []
    for fn in os.listdir(TOPICS):
        if not fn.endswith(".json"):
            continue
        rec = load_topic(fn[:-5])
        if not rec:
            continue
        for d in rec.get("doubts") or []:
            if status and d.get("status") != status:
                continue
            item = dict(d)
            item["topicId"] = rec.get("id")
            item["topic"] = (rec.get("spec") or {}).get("title") or rec.get("question")
            out.append(item)
    out.sort(key=lambda x: x.get("at") or 0, reverse=True)
    return out[:limit]


def mark_long_pending(days=14):
    """超过 14 天没处理的疑点标成 stale，供周报统计。"""
    n = 0
    cutoff = time.time() - days * 86400
    for fn in os.listdir(TOPICS):
        if not fn.endswith(".json"):
            continue
        rec = load_topic(fn[:-5])
        if not rec:
            continue
        touched = False
        for d in rec.get("doubts") or []:
            if d.get("status") == "open" and (d.get("at") or 0) < cutoff and not d.get("stale"):
                d["stale"] = True
                touched = True
                n += 1
        if touched:
            write_rec(rec)
    return n


def handle_doubts(qs):
    status = (qs.get("status") or [""])[0] if isinstance(qs, dict) else ""
    items = collect_doubts(status or None)
    open_n = len([d for d in collect_doubts("open")])
    return 200, {"doubts": items, "open": open_n}


def handle_doubt_create(b):
    tid = str(b.get("topicId") or "")
    text = str(b.get("text") or "").strip()
    if not text:
        return 400, {"error": "need text"}
    d = add_doubt(tid, text, source=str(b.get("source") or "user"),
                  page=b.get("page"), term=str(b.get("term") or ""))
    if not d:
        return 200, {"ok": True, "duplicated": True}
    return 200, {"ok": True, "doubt": d}


def handle_doubt_update(b):
    rec = load_topic(str(b.get("topicId") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    did = str(b.get("doubtId") or "")
    status = str(b.get("status") or "")
    if status not in ("open", "investigating", "resolved", "accepted", "dropped"):
        return 400, {"error": "bad status"}
    res = str(b.get("resolution") or "").strip()
    if status == "resolved" and not res:
        return 400, {"error": "解决必须写结论"}
    for d in rec.get("doubts") or []:
        if d.get("id") == did:
            d["status"] = status
            d["by"] = "user"
            d["updatedAt"] = time.time()
            if res:
                d["resolution"] = res[:400]
            write_rec(rec)
            return 200, {"ok": True, "doubt": d}
    return 404, {"error": "no such doubt"}


# ---------------- 删除 / 回收站 ----------------
TRASH_DIR = os.path.join(ROOT, "trash")
os.makedirs(TRASH_DIR, exist_ok=True)


def _trash_index():
    """回收站清单：文件名 = <原id>.json，附带删除时间。"""
    out = []
    for fn in sorted(os.listdir(TRASH_DIR), reverse=True):
        if not fn.endswith(".json"):
            continue
        fp = os.path.join(TRASH_DIR, fn)
        try:
            import json as _j
            with open(fp, encoding="utf-8") as f:
                rec = _j.load(f)
        except Exception:
            rec = {}
        out.append({"id": fn[:-5],
                    "title": (rec.get("spec") or {}).get("title") or rec.get("question") or fn[:-5],
                    "deletedAt": int((rec.get("deletedAt") or 0))})
    return out


def handle_delete(b):
    """软删除：话题 JSON 移入 trash/，同时摘掉课程回链、删掉对应笔记。"""
    tid = str(b.get("id") or "")
    rec = load_topic(tid)
    if not rec:
        return 404, {"error": "no such topic"}
    title = (rec.get("spec") or {}).get("title") or rec.get("question") or tid

    rec["deletedAt"] = time.time()
    dst = os.path.join(TRASH_DIR, tid + ".json")
    try:
        atomic_write_json(dst, rec)
        os.remove(topic_path(tid))
    except Exception as e:
        sys.stderr.write("[delete] %s\n" % err_brief(e))
        return 500, {"error": "删除失败"}

    # 概念卡一并删掉：卡是这篇内容的入口，留着会变成点开就 404 的死框
    try:
        c = concept_of_topic(tid)
        if c:
            os.remove(concept_path(c["id"]))
    except Exception as e:
        sys.stderr.write("[delete-concept] %s\n" % err_brief(e))

    # 课程里指向它的节点置空，避免点进去 404
    try:
        for fn in os.listdir(COURSES_DIR):
            if not fn.endswith(".json"):
                continue
            c = load_course(fn[:-5])
            if not c:
                continue
            touched = False
            for n in c.get("nodes") or []:
                if n.get("topicId") == tid:
                    n["topicId"] = None
                    touched = True
            if touched:
                save_course(c)
    except Exception as e:
        sys.stderr.write("[delete-course] %s\n" % err_brief(e))

    # 笔记文件一并移走
    try:
        nfp = os.path.join(NOTES_DIR, note_slug(rec))
        if os.path.isfile(nfp):
            os.replace(nfp, os.path.join(TRASH_DIR, tid + ".md"))
    except Exception as e:
        sys.stderr.write("[delete-note] %s\n" % err_brief(e))

    return 200, {"ok": True, "id": tid, "title": title, "trash": dst}


def handle_restore(b):
    tid = str(b.get("id") or "")
    src = os.path.join(TRASH_DIR, tid + ".json")
    if not os.path.isfile(src):
        return 404, {"error": "回收站里没有这条"}
    try:
        import json as _j
        with open(src, encoding="utf-8") as f:
            rec = _j.load(f)
        rec.pop("deletedAt", None)
        atomic_write_json(topic_path(tid), rec)
        os.remove(src)
        md = os.path.join(TRASH_DIR, tid + ".md")
        if os.path.isfile(md):
            os.replace(md, os.path.join(NOTES_DIR, note_slug(rec)))
    except Exception as e:
        sys.stderr.write("[restore] %s\n" % err_brief(e))
        return 500, {"error": "恢复失败"}
    return 200, {"ok": True, "id": tid}


def handle_purge(b):
    """彻底删除一条回收站记录（不可恢复）。"""
    tid = str(b.get("id") or "")
    removed = 0
    for ext in (".json", ".md"):
        fp = os.path.join(TRASH_DIR, tid + ext)
        if os.path.isfile(fp):
            os.remove(fp)
            removed += 1
    if not removed:
        return 404, {"error": "回收站里没有这条"}
    return 200, {"ok": True, "id": tid}


# ---------------- 备份与恢复 ----------------
BACKUP_DIR = os.path.join(ROOT, "backups")
os.makedirs(BACKUP_DIR, exist_ok=True)
_BACKUP_RE = re.compile(r"^vibe-\d{8}-\d{6}\.zip$")


def make_backup():
    """把 topics / courses / notes / settings 打成一个 zip。"""
    import zipfile
    stamp = time.strftime("%Y%m%d-%H%M%S")
    name = "vibe-%s.zip" % stamp
    fp = os.path.join(BACKUP_DIR, name)
    n = {"topics": 0, "courses": 0, "notes": 0}
    with zipfile.ZipFile(fp, "w", zipfile.ZIP_DEFLATED) as z:
        for sub in ("topics", "courses", "notes"):
            d = os.path.join(ROOT, sub)
            if not os.path.isdir(d):
                continue
            for fn in sorted(os.listdir(d)):
                full = os.path.join(d, fn)
                if os.path.isfile(full):
                    z.write(full, "%s/%s" % (sub, fn))
                    n[sub] += 1
        if os.path.isfile(SETTINGS_PATH):
            z.write(SETTINGS_PATH, "settings.json")
    return {"name": name, "path": fp, "size": os.path.getsize(fp), "files": n,
            "at": time.time()}


def list_backups():
    out = []
    for fn in sorted(os.listdir(BACKUP_DIR), reverse=True):
        if not _BACKUP_RE.match(fn):
            continue
        fp = os.path.join(BACKUP_DIR, fn)
        try:
            import zipfile
            with zipfile.ZipFile(fp) as z:
                counts = {}
                for n in z.namelist():
                    key = n.split("/")[0]
                    counts[key] = counts.get(key, 0) + 1
        except Exception:
            counts = {}
        out.append({"name": fn, "size": os.path.getsize(fp),
                    "at": os.path.getmtime(fp), "files": counts})
    return out


def restore_backup(name):
    """从 backups/ 里的某个 zip 恢复。覆盖同名文件，不删除备份里没有的。"""
    import zipfile
    if not _BACKUP_RE.match(str(name or "")):
        return 400, {"error": "非法备份名"}
    fp = os.path.join(BACKUP_DIR, name)
    if not os.path.isfile(fp):
        return 404, {"error": "备份不存在"}

    restored = {"topics": 0, "courses": 0, "notes": 0, "settings": 0}
    try:
        with zipfile.ZipFile(fp) as z:
            for member in z.namelist():
                norm = os.path.normpath(member).replace("\\", "/")
                if norm.startswith("..") or norm.startswith("/"):
                    continue                                   # zip slip
                head = norm.split("/")[0]
                if head not in ("topics", "courses", "notes") and norm != "settings.json":
                    continue
                if norm == "settings.json":
                    data = z.read(member)
                    with open(SETTINGS_PATH, "wb") as f:
                        f.write(data)
                    restored["settings"] = 1
                    continue
                base = os.path.basename(norm)
                if not base or base.startswith("."):
                    continue
                dst_dir = os.path.join(ROOT, head)
                os.makedirs(dst_dir, exist_ok=True)
                dst = os.path.join(dst_dir, base)
                if not os.path.normpath(dst).startswith(os.path.normpath(dst_dir)):
                    continue
                with open(dst, "wb") as f:
                    f.write(z.read(member))
                restored[head] += 1
    except Exception as e:
        sys.stderr.write("[restore] %s\n" % err_brief(e))
        return 500, {"error": "恢复失败"}
    return 200, {"ok": True, "name": name, "restored": restored}


def handle_backup(b):
    if b.get("action") == "restore":
        return restore_backup(str(b.get("name") or ""))
    info = make_backup()
    return 200, {"ok": True, **info, "backups": list_backups()}


# ---------------- 话题元信息（改） ----------------
def handle_topic_meta(b):
    """改标题与标签。不动结构、不动正文。"""
    tid = str(b.get("id") or "")
    rec = load_topic(tid)
    if not rec:
        return 404, {"error": "no such topic"}
    spec = rec.setdefault("spec", {})
    changed = {}
    if "title" in b:
        title = str(b.get("title") or "").strip()[:40]
        if not title:
            return 400, {"error": "标题不能为空"}
        spec["title"] = title
        changed["title"] = title
    if "tags" in b:
        raw = b.get("tags")
        if isinstance(raw, str):
            raw = re.split(r"[,，\s]+", raw)
        tags = []
        for x in (raw or []):
            t = str(x).strip()[:8]
            if t and t not in tags:
                tags.append(t)
        rec["tags"] = tags[:6]
        spec["tags"] = tags[:6]
        changed["tags"] = tags[:6]
    if not changed:
        return 400, {"error": "nothing to change"}
    rec.setdefault("edits", []).append({"at": time.time(), "kind": "meta", "changed": changed})
    write_rec(rec)
    return 200, {"ok": True, "title": spec.get("title"), "tags": rec.get("tags") or []}


# ---------------- 疑点自动核查 ----------------
DOUBT_RESOLVER = """你是核查员。给你一条「疑点」和它所在文章的上下文，判断这条疑点能不能定下来。

只输出 JSON：
{"verdict": "resolved | accepted | needs_user",
 "answer": "一句话结论（40 字内）",
 "why": "依据（80 字内，说清凭什么这么判）",
 "page": 页码（1 起，指需要修订的那一页；不需要修订就 null）,
 "patch": "改写后的该页正文；不改就 null"}

判定标准（严格照做）：
- resolved：事实与机制清楚，你能说清为什么。必须同时给出 why。
- accepted：确实存在学界分歧、教材写法不一，或现有材料不足以判断。answer 要写清分歧在哪、各自适用什么范围。
- needs_user：这条取决于用户自己的目标或偏好（例如要不要学到实现细节），给出一句建议。
- 拿不准就选 accepted，不要硬判成 resolved。
- patch 只在确有必要修正时给，长度与原文相当，保持 LaTeX 与 Markdown 原样，不要动结构与分页。""" + LANG_RULES


def _doubt_context(rec, doubt):
    """给核查员看的上下文：疑点 + 指向的页 + 全文小标题。"""
    spec = rec.get("spec") or {}
    steps = spec.get("steps") or []
    page = doubt.get("page")
    ctx = {"title": spec.get("title"), "summary": spec.get("summary"),
           "terms": [n.get("label") for n in (spec.get("nodes") or [])][:10],
           "pages": [{"n": i + 1, "caption": st.get("caption"),
                      "detail": (st.get("detail") or "")[:600]} for i, st in enumerate(steps)]}
    if isinstance(page, int) and 1 <= page <= len(steps):
        ctx["target_page"] = page
    return ctx


def resolve_one(tid, did, model=None, timeout=None):
    """核查一条疑点，必要时改写它指的那一页。返回处理结果。"""
    rec = load_topic(tid)
    if not rec:
        return {"ok": False, "error": "no such topic"}
    doubt = next((d for d in (rec.get("doubts") or []) if d.get("id") == did), None)
    if not doubt:
        return {"ok": False, "error": "no such doubt"}
    if doubt.get("status") in ("resolved", "dropped"):
        return {"ok": True, "skipped": True, "status": doubt["status"]}

    payload = {"doubt": doubt.get("text"), "source": doubt.get("source"),
               "context": _doubt_context(rec, doubt)}
    try:
        raw = call_pi(json.dumps(payload, ensure_ascii=False),
                      system=DOUBT_RESOLVER, model=model or CFG.get("critic_model") or CFG["model"],
                      timeout=timeout or 90)
        data = extract_json(raw)
    except Exception as e:
        sys.stderr.write("[doubt-auto] %s\n" % err_brief(e))
        return {"ok": False, "error": "核查失败"}

    verdict = str(data.get("verdict") or "").strip()
    if verdict not in ("resolved", "accepted", "needs_user"):
        verdict = "accepted"
    answer = str(data.get("answer") or "")[:200]
    why = str(data.get("why") or "")[:300]
    page = data.get("page")
    patch = data.get("patch")

    changed_page = None
    if verdict == "resolved" and isinstance(patch, str) and len(patch) >= 60:
        steps = (rec.get("spec") or {}).get("steps") or []
        idx = (int(page) - 1) if isinstance(page, int) and 1 <= page <= len(steps) else doubt.get("page")
        if isinstance(idx, int) and 0 <= idx < len(steps):
            old = steps[idx].get("detail") or ""
            if patch.strip() != old.strip():
                rec.setdefault("edits", []).append(
                    {"at": time.time(), "kind": "doubt", "page": idx + 1,
                     "before": old[:400], "after": patch[:400], "doubtId": did})
                steps[idx]["detail"] = patch
                steps[idx]["editedBy"] = "auto"
                changed_page = idx + 1

    doubt["status"] = "resolved" if verdict == "resolved" else (
        "accepted" if verdict == "accepted" else "investigating")
    doubt["resolution"] = ("%s｜%s" % (answer, why)) if answer else why
    doubt["by"] = "auto"
    doubt["updatedAt"] = time.time()
    doubt["verdict"] = verdict
    if verdict == "needs_user":
        doubt["suggestion"] = why
    write_rec(rec)
    return {"ok": True, "id": did, "verdict": verdict, "answer": answer, "why": why,
            "changedPage": changed_page}


def handle_doubt_auto(b):
    """批量自动核查：单次最多 3 条，只处理未决的。"""
    tid = str(b.get("topicId") or "")
    try:
        limit = min(3, max(1, int(b.get("limit") or 2)))
    except (TypeError, ValueError):
        limit = 2
    targets = []
    if tid:
        rec = load_topic(tid)
        if not rec:
            return 404, {"error": "no such topic"}
        targets = [(tid, d["id"]) for d in (rec.get("doubts") or [])
                   if d.get("status") in ("open", "investigating")][:limit]
    else:
        for d in collect_doubts("open")[:limit]:
            targets.append((d["topicId"], d["id"]))

    results = []
    for t, did in targets:
        with _PI_GATE:
            r = resolve_one(t, did)
        results.append(r)
    resolved = len([r for r in results if r.get("verdict") == "resolved"])
    accepted = len([r for r in results if r.get("verdict") == "accepted"])
    fixed = len([r for r in results if r.get("changedPage")])
    return 200, {"ok": True, "checked": len(results), "resolved": resolved,
                 "accepted": accepted, "fixed": fixed, "results": results}


# ---------------- 体系学习（course） ----------------
COURSES_DIR = os.path.join(ROOT, "courses")
os.makedirs(COURSES_DIR, exist_ok=True)

COURSE_SYSTEM = """你是课程设计者。给定一个领域（可选学习目标），产出一张**概念依赖图**。

只输出一个 JSON，放在 ```json 代码块里：
{
  "title": "领域名（不超过 14 字）",
  "summary": "这门课学完能得到什么（不超过 40 字）",
  "nodes": [
    {"id": "n1", "label": "概念（不超过 10 字）", "plain": "大白话（不超过 14 字）", "deps": []},
    {"id": "n3", "label": "后置概念", "plain": "…", "deps": ["n1", "n2"]}
  ]
}

硬性规则：
1. 8–16 个概念，宁少勿滥。每个概念必须是**能被单独讲清、单独自测**的单元，不要写"体系概述"这种空壳。
2. deps 列出**直接前置概念**（学它之前应该先懂什么），可以为空数组。**必须无环**。
3. 从基础到应用排列：id 顺序即建议学习顺序，前面的 id 尽量是后面的前置。
4. label 用名词术语，不要动词短语；不要出现编号、括号解释。
5. 覆盖这个领域的骨架即可，不要为了凑数加边角料。""" + LANG_RULES


def course_path(cid):
    return os.path.join(COURSES_DIR, cid + ".json")


def _ranks_from_deps(nodes):
    """按 deps 算层级（最长路径），有环就断掉回边。"""
    ids = [n["id"] for n in nodes]
    deps = {n["id"]: [d for d in (n.get("deps") or []) if d in ids] for n in nodes}
    rank = {i: 0 for i in ids}
    for _ in range(len(ids) + 2):
        changed = False
        for i in ids:
            for d in deps[i]:
                if rank[i] < rank[d] + 1:
                    rank[i] = rank[d] + 1
                    changed = True
        if not changed:
            break
    return rank


def make_course(title, goal=""):
    prompt = ("领域：" + title + ("\n学习目标：" + goal if goal else "") +
              "\n请给出概念依赖图。")
    raw = call_pi(prompt, system=COURSE_SYSTEM, model=CFG["model"], timeout=CFG["timeout"])
    try:
        data = extract_json(raw)
    except Exception:
        raw2 = call_pi(prompt + chr(10) + "（上次输出不是合法 JSON，请只输出 JSON。）",
                       system=COURSE_SYSTEM, model=CFG["model"], timeout=CFG["timeout"])
        data = extract_json(raw2)

    nodes = []
    seen = set()
    for i, n in enumerate((data.get("nodes") or [])[:16]):
        if not isinstance(n, dict):
            continue
        nid = re.sub(r"[^0-9a-zA-Z_-]", "", str(n.get("id") or ""))[:12] or ("n%d" % (i + 1))
        while nid in seen:
            nid += "_2"
        seen.add(nid)
        nodes.append({"id": nid,
                      "label": str(n.get("label") or nid).strip()[:24],
                      "plain": str(n.get("plain") or "").strip()[:40],
                      "deps": [str(d) for d in (n.get("deps") or []) if str(d) in
                               {str(x.get("id")) for x in (data.get("nodes") or []) if isinstance(x, dict)}],
                      "topicId": None})
    if len(nodes) < 4:
        raise ValueError("概念少于 4 个，模型输出不可用")
    # 依赖改成存在的 id
    ids = {n["id"] for n in nodes}
    for n in nodes:
        n["deps"] = [d for d in n["deps"] if d in ids and d != n["id"]]

    rank = _ranks_from_deps(nodes)
    for n in nodes:
        n["rank"] = min(6, rank.get(n["id"], 0))

    edges = []
    for n in nodes:
        for d in n["deps"]:
            edges.append({"from": d, "to": n["id"], "label": ""})

    cid = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:4]
    course = {"id": cid, "title": str(data.get("title") or title)[:40],
              "summary": str(data.get("summary") or goal)[:120],
              "goal": goal, "createdAt": time.time(),
              "nodes": nodes, "edges": edges}
    atomic_write_json(course_path(cid), course)
    return course


def load_course(cid):
    if not re.fullmatch(r"[0-9a-zA-Z\-]{6,40}", cid or ""):
        return None
    fp = course_path(cid)
    if not os.path.isfile(fp):
        return None
    try:
        with open(fp, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def save_course(course):
    atomic_write_json(course_path(course["id"]), course)
    return course


def node_mastery(node):
    """按关联话题的答题记录判定掌握度。"""
    if not node.get("topicId"):
        return "none"
    rec = load_topic(node["topicId"])
    if not rec:
        return "none"
    revs = rec.get("reviews") or []
    if not revs:
        return "new"
    last = [r.get("finalScore") or 0 for r in revs[-3:]]
    avg = sum(last) / float(len(last))
    if any((d.get("status") or "") in ("open", "investigating") for d in (rec.get("doubts") or [])):
        return "learning"          # 有未决疑点，再高的分也不算掌握
    if avg >= 2.5:
        return "mastered"
    if avg >= 1.5:
        return "learning"
    return "weak"


def course_view(course):
    nodes = []
    for n in course.get("nodes") or []:
        st = node_mastery(n)
        row = dict(n, mastery=st)
        if n.get("topicId"):
            tr = load_topic(n["topicId"]) or {}
            if tr.get("generating"):
                row["generating"] = True
                row["mastery"] = "none"
        nodes.append(row)
    learned = sum(1 for n in nodes if n["mastery"] != "none")
    # 建议下一步：自身未学、前置都已掌握或已学
    nxt = None
    for n in nodes:
        if n["mastery"] != "none":
            continue
        deps = list(n.get("deps") or [])
        ok = True
        for d in deps:
            dep = next((x for x in nodes if x["id"] == d), None)
            if dep is not None and dep["mastery"] == "none":
                ok = False
                break
        if ok:
            nxt = n
            break
    return {"id": course["id"], "title": course["title"], "summary": course.get("summary"),
            "goal": course.get("goal"), "createdAt": course.get("createdAt"),
            "nodes": nodes, "edges": course.get("edges") or [],
            "learned": learned, "total": len(nodes), "next": nxt}


def list_courses():
    out = []
    for fn in sorted(os.listdir(COURSES_DIR), reverse=True):
        if not fn.endswith(".json"):
            continue
        c = load_course(fn[:-5])
        if not c:
            continue
        v = course_view(c)
        out.append({"id": c["id"], "title": c["title"], "summary": c.get("summary"),
                    "learned": v["learned"], "total": v["total"], "createdAt": c.get("createdAt")})
    return out


def _rewrite_details(spec, advice="", indexes=None):
    """调一次模型重写 detail，返回是否写入了新文本。

    ``indexes`` 给定时只发这几页（按传入顺序对回原页），省调用时间。
    """
    steps = spec.get("steps") or []
    idx = [i for i in (indexes if indexes is not None else range(len(steps)))
           if 0 <= i < len(steps)]
    if not idx:
        return False
    payload = {"details": [steps[i].get("detail") or "" for i in idx]}
    prompt = "按规则改写下面这些段落：\n" + json.dumps(payload, ensure_ascii=False)
    if advice:
        prompt += "\n\n上一版还有这些问题，这次必须彻底改掉：" + advice
    raw = call_pi(prompt, system=STYLE_FIX_SYSTEM, model=CFG["model"], timeout=CFG["timeout"])
    data = extract_json(raw)
    new = data.get("details") or []
    wrote = False
    for pos, i in enumerate(idx):
        if pos < len(new) and isinstance(new[pos], str) and len(new[pos]) >= 50:
            steps[i]["detail"] = new[pos]
            steps[i]["editedBy"] = steps[i].get("editedBy") or "style"
            wrote = True
    return wrote


def handle_restyle(b):
    """对已生成的旧篇做一次文风重写：只改 detail，节点与分页不动。"""
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    spec = rec.get("spec") or {}
    before = len(spec_style_hits(spec))
    if before == 0:
        return 200, {"ok": True, "changed": False, "before": 0, "after": 0}

    best, advice = before, ""
    hit_idx = [i for i, st in enumerate(spec.get("steps") or []) if step_style_hits(st)]
    for _ in range(2):
        try:
            _rewrite_details(spec, advice, hit_idx)
        except Exception as e:
            sys.stderr.write("[restyle-fail] %s\n" % err_brief(e))
            if _ == 0:
                return 200, {"ok": False, "message": "改写失败，再试一次"}
            break
        now = len(spec_style_hits(spec))
        if now == 0 or now >= best:
            break
        best = now
        advice = "、".join(sorted({h[0] for h in spec_style_hits(spec)}))
    after = len(spec_style_hits(spec))
    spec["style"] = {"hits": after, "before": before, "fixed": True,
                     "items": [h[0] for h in spec_style_hits(spec)][:6]}
    rec["spec"] = spec
    rec.setdefault("edits", []).append({"at": time.time(), "kind": "style",
                                        "before": before, "after": after})
    write_rec(rec)
    return 200, {"ok": True, "changed": True, "before": before, "after": after, "spec": spec}


def handle_course_create(b):
    title = str(b.get("title") or "").strip()[:60]
    if not title:
        return 400, {"error": "need title"}
    course = make_course(title, str(b.get("goal") or "").strip()[:120])
    return 200, {"ok": True, "course": course_view(course)}


def handle_course_get(cid):
    c = load_course(cid)
    if not c:
        return 404, {"error": "no such course"}
    return 200, {"course": course_view(c)}


_COURSE_GEN_LOCK = {}   # key -> 开始时间，超过 5 分钟视为失效


def handle_course_learn(b):
    """没学过就生成一个话题并回链；学过直接返回。"""
    c = load_course(str(b.get("courseId") or ""))
    if not c:
        return 404, {"error": "no such course"}
    nid = str(b.get("nodeId") or "")
    node = next((n for n in c.get("nodes") or [] if n["id"] == nid), None)
    if not node:
        return 404, {"error": "no such node"}
    if node.get("topicId") and load_topic(node["topicId"]):
        return 200, {"ok": True, "topicId": node["topicId"], "created": False,
                     "spec": (load_topic(node["topicId"]) or {}).get("spec")}
    lock_key = c["id"] + ":" + nid
    started = _COURSE_GEN_LOCK.get(lock_key)
    if started and (time.time() - started) < 300:
        return 409, {"error": "busy", "message": "这个节点正在生成，等它完成",
                     "waitSec": int(300 - (time.time() - started))}
    _COURSE_GEN_LOCK[lock_key] = time.time()

    pre = [x["label"] for x in c["nodes"] if x["id"] in (node.get("deps") or [])]
    post = [x["label"] for x in c["nodes"] if nid in (x.get("deps") or [])]
    q = "在《%s》这个体系里学「%s」这个环节。" % (c["title"], node["label"])
    if node.get("plain"):
        q += "它的意思是：%s。" % node["plain"]
    if pre:
        q += "前置概念已经学了：%s。" % "、".join(pre[:3])
    if post:
        q += "它为后面的%s打基础。" % "、".join(post[:3])
    q += "请讲清它解决什么问题、依赖前置的什么、怎么用。"

    # 先落一张占位卡：切页面再回来也能看到这一节正在生成
    stub_tid = None
    stub_cid = None
    stub_spec = {"title": node["label"], "summary": node.get("plain") or "正在生成…",
                 "tags": [c["title"]], "nodes": [], "edges": [], "steps": [],
                 "generating": True}
    try:
        stub_tid = save_topic(stub_spec, q[:300])
        rec0 = load_topic(stub_tid) or {}
        rec0["generating"] = True
        rec0["course"] = {"id": c["id"], "node": nid, "title": c["title"]}
        write_rec(rec0)
        node["topicId"] = stub_tid
        save_course(c)
        stub_cid = create_concept_from_topic(stub_tid, stub_spec, q[:300])
        card0 = load_concept(stub_cid) if stub_cid else None
        if card0 is not None:
            card0["systems"] = [c["id"]]
            card0["generating"] = True
            save_concept(card0)
    except Exception as e:
        sys.stderr.write("[course-stub-fail] %s\n" % err_brief(e))

    def drop_stub():
        """生成失败时把占位卡收回，别留一张空壳。"""
        try:
            if stub_cid:
                fp = os.path.join(CONCEPTS_DIR, stub_cid + ".json")
                if os.path.exists(fp):
                    os.remove(fp)
            if stub_tid:
                fp2 = topic_path(stub_tid)
                if os.path.exists(fp2):
                    os.remove(fp2)
            node["topicId"] = None
            save_course(c)
        except Exception as e:
            sys.stderr.write("[course-stub-clean] %s\n" % err_brief(e))

    try:
        with _PI_GATE:
            spec, warns, attempts = ask_model(q[:300])
    except Exception as e:
        _COURSE_GEN_LOCK.pop(lock_key, None)
        sys.stderr.write("[course-gen-fail] %s\n" % err_brief(e))
        drop_stub()
        return 200, {"error": "upstream_unavailable", "message": "模型没给出可用结果，重试一次"}

    if stub_tid:
        rec = load_topic(stub_tid) or {}
        rec["spec"] = spec
        rec["generating"] = False
        rec["updatedAt"] = time.time()
        rec["course"] = {"id": c["id"], "node": nid, "title": c["title"]}
        write_rec(rec)
        tid = stub_tid
        try:
            if stub_cid:
                fp = os.path.join(CONCEPTS_DIR, stub_cid + ".json")
                if os.path.exists(fp):
                    os.remove(fp)
        except Exception:
            pass
    else:
        tid = save_topic(spec, q[:300])
    for u in (spec.get("unsure") or [])[:3]:
        try:
            add_doubt(tid, (u.get("text") or "") if isinstance(u, dict) else str(u),
                      source="model", page=(u.get("page") if isinstance(u, dict) else None))
        except Exception:
            pass
    node["topicId"] = tid
    save_course(c)
    try:
        cid = create_concept_from_topic(tid, spec, q[:300])
        card = load_concept(cid)
        if card is not None:
            card["systems"] = [c["id"]]
            card.pop("generating", None)
            save_concept(card)
        _COURSE_GEN_LOCK.pop(lock_key, None)
    except Exception as e:
        sys.stderr.write("[course-concept-fail] %s\n" % err_brief(e))
        _COURSE_GEN_LOCK.pop(lock_key, None)
    rec = load_topic(tid) or {}
    rec["course"] = {"id": c["id"], "node": nid, "title": c["title"]}
    write_rec(rec)
    try:
        start_quality(tid, q[:300], spec)
    except Exception as e:
        sys.stderr.write("[course-quality] %s\n" % err_brief(e))
    return 200, {"ok": True, "topicId": tid, "created": True, "spec": spec,
                 "warnings": warns, "attempts": attempts}


def handle_unlink(b):
    """把话题从体系里摘出来：清掉课程节点的 topicId 与话题上的 course 字段。"""
    tid = str(b.get("topicId") or "")
    rec = load_topic(tid)
    if not rec:
        return 404, {"error": "no such topic"}
    cid = (rec.get("course") or {}).get("id")
    if cid:
        c = load_course(cid)
        if c:
            for n in c.get("nodes") or []:
                if n.get("topicId") == tid:
                    n["topicId"] = None
            save_course(c)
    rec.pop("course", None)
    write_rec(rec)
    return 200, {"ok": True}


def handle_course_link(b):
    c = load_course(str(b.get("courseId") or ""))
    if not c:
        return 404, {"error": "no such course"}
    nid = str(b.get("nodeId") or "")
    tid = str(b.get("topicId") or "")
    node = next((n for n in c.get("nodes") or [] if n["id"] == nid), None)
    if not node or not load_topic(tid):
        return 400, {"error": "bad node or topic"}
    node["topicId"] = tid
    save_course(c)
    return 200, {"ok": True}


# ---------------- 笔记文件树 ----------------
NOTES_DIR = os.path.join(ROOT, "notes")
os.makedirs(NOTES_DIR, exist_ok=True)
_INDEX_MD_AT = [0.0]


def note_slug(rec):
    spec = rec.get("spec") or {}
    title = (spec.get("title") or rec.get("question") or "未命名").strip()
    safe = re.sub(r'[\\/:*?"<>|\s]+', "-", title)[:40].strip("-") or "note"
    return "%s-%s.md" % (safe, (rec.get("id") or "")[-4:])


def note_markdown(rec):
    spec = rec.get("spec") or {}
    nm = {n["id"]: n for n in spec.get("nodes") or []}
    labels = {n.get("label") for n in spec.get("nodes") or [] if n.get("label")}
    q = rec.get("quality") or {}
    tags = rec.get("tags") or spec.get("tags") or []
    L = ["---"]
    L.append("id: %s" % rec.get("id", ""))
    L.append("tags: [%s]" % ", ".join(tags))
    L.append("created: %s" % time.strftime("%Y-%m-%d", time.localtime(rec.get("createdAt") or time.time())))
    if q:
        L.append("quality: %s（准确 %s / 深度 %s / 清晰 %s）" % (
            q.get("status"), (q.get("scores") or {}).get("accuracy", "-"),
            (q.get("scores") or {}).get("depth", "-"), (q.get("scores") or {}).get("clarity", "-")))
    revs = rec.get("reviews") or []
    if revs:
        L.append("reviews: %d 次，下次 %s" % (
            len(revs), time.strftime("%Y-%m-%d", time.localtime(rec.get("nextReviewAt") or 0))))
    L += ["---", ""]
    L.append("# " + (spec.get("title") or rec.get("question") or "未命名"))
    L.append("")
    if spec.get("summary"):
        L += ["> " + spec["summary"], ""]
    L.append("- 原始问题：" + (rec.get("question") or ""))
    L.append("")

    # 大纲
    if spec.get("steps"):
        L.append("## 大纲")
        for i, st in enumerate(spec["steps"], 1):
            L.append("%d. %s" % (i, st.get("caption") or "第 %d 页" % i))
        L.append("")

    # 正文（页标题作小标题）
    for i, st in enumerate(spec.get("steps") or [], 1):
        heads = [nm[x].get("label") for x in (st.get("focus") or []) if x in nm]
        L += ["## %d. %s" % (i, st.get("caption") or "、".join(heads) or "第 %d 页" % i), ""]
        if st.get("detail"):
            L += [st["detail"], ""]
        if st.get("points"):
            L += ["- " + x for x in st["points"]] + [""]

    # 术语（带双链）
    if spec.get("nodes"):
        L += ["## 术语"]
        for n in spec["nodes"]:
            lab = n.get("label") or ""
            link = (" → [[" + lab + "]]") if lab in labels else ""
            L.append("- **%s** — %s%s" % (lab, n.get("plain") or "", link))
        L += [""]

    # 关系
    if spec.get("edges"):
        L += ["## 关系"]
        for e in spec["edges"]:
            a = nm.get(e["from"], {}).get("label", e["from"])
            b = nm.get(e["to"], {}).get("label", e["to"])
            L.append("- %s → %s%s" % (a, b, ("（%s）" % e["label"]) if e.get("label") else ""))
        L += [""]

    # 追问
    turns = rec.get("turns") or []
    if len(turns) > 1:
        L += ["## 追问记录"]
        for i, t in enumerate(turns, 1):
            when = time.strftime("%m-%d %H:%M", time.localtime(t.get("at") or 0))
            L.append("- **Q%d**（%s）%s" % (i, when, t.get("q") or ""))
            if t.get("kind") == "chat" and t.get("answer"):
                L.append("  > " + t["answer"].replace("\n", " ")[:200])
            elif t.get("addedNodes"):
                names = [nm[x].get("label", x) for x in t["addedNodes"] if x in nm]
                L.append("  > 新增：" + "、".join(names))
        L += [""]

    # 自测
    if spec.get("quiz"):
        L += ["## 自测"]
        for i, qq in enumerate(spec["quiz"], 1):
            L += ["%d. %s" % (i, qq.get("q")), "   - 参考答案：%s" % qq.get("a")]
        L += [""]

    # 作答历史
    revs = rec.get("reviews") or []
    if revs:
        L += ["## 我的作答"]
        for r in revs[-10:]:
            when = time.strftime("%m-%d", time.localtime(r.get("at") or 0))
            L.append("- %s 第 %d 题 %d 分%s" % (when, (r.get("qIndex") or 0) + 1, r.get("finalScore") or 0,
                                               "（我覆盖）" if r.get("override") else ""))
        L += [""]

    # 我的理解
    if rec.get("myNote"):
        L += ["## 我的理解", "", rec["myNote"], ""]

    # 修订
    edits = rec.get("edits") or []
    if edits:
        L += ["## 修订记录", ""]
        src = {"turn": "追问", "critic": "质检", "daily": "每日复检", "user": "手改", "rollback": "回滚"}
        for e in edits[-8:]:
            L.append("- %s 第 %d 页 · %s · %s" % (
                time.strftime("%m-%d %H:%M", time.localtime(e.get("at") or 0)),
                (e.get("stepIndex") or 0) + 1, src.get(e.get("source"), e.get("source")),
                (e.get("reason") or "")[:40]))
        L += [""]

    L += ["---", "由 Vibe-Pi 生成 · %s" % rec.get("id", "")]
    return "\n".join(L)


def export_note(rec):
    try:
        path = os.path.join(NOTES_DIR, note_slug(rec))
        with open(path, "w", encoding="utf-8") as f:
            f.write(note_markdown(rec))
        _INDEX_MD_AT[0] = 0.0
        return path
    except Exception as e:
        sys.stderr.write("[note-export] %s\n" % err_brief(e))
        return None


def rebuild_notes_index(force=False):
    if not force and time.time() - _INDEX_MD_AT[0] < 10:
        return
    groups = {}
    for t in list_topics():
        rec = load_topic(t["id"]) or {}
        tags = rec.get("tags") or (rec.get("spec") or {}).get("tags") or ["未分类"]
        groups.setdefault(tags[0] if tags else "未分类", []).append(rec)
    L = ["# Vibe-Pi 笔记索引", "", "共 %d 篇。" % sum(len(v) for v in groups.values()), ""]
    for tag in sorted(groups):
        L += ["## " + tag, ""]
        for rec in sorted(groups[tag], key=lambda r: -(r.get("createdAt") or 0)):
            spec = rec.get("spec") or {}
            L.append("- [%s](%s) · %d 页" % (spec.get("title") or rec.get("question"),
                                             note_slug(rec), len(spec.get("steps") or [])))
        L.append("")
    try:
        with open(os.path.join(NOTES_DIR, "INDEX.md"), "w", encoding="utf-8") as f:
            f.write("\n".join(L))
        _INDEX_MD_AT[0] = time.time()
    except Exception as e:
        sys.stderr.write("[notes-index] %s\n" % err_brief(e))


def export_all_notes():
    n = 0
    for t in list_topics():
        rec = load_topic(t["id"]) or {}
        if rec and export_note(rec):
            n += 1
    rebuild_notes_index(force=True)
    return n


# ---------------- 索引与检索 ----------------
_INDEX = {"docs": {}, "bigrams": {}, "terms": {}, "built": 0.0}


def _index_text(rec):
    spec = rec.get("spec") or {}
    parts = [rec.get("question") or "", spec.get("title") or "", spec.get("summary") or ""]
    for st in spec.get("steps") or []:
        parts += [st.get("caption") or "", st.get("detail") or ""]
    for n in spec.get("nodes") or []:
        parts += [n.get("label") or "", n.get("plain") or ""]
    for q in spec.get("quiz") or []:
        parts += [q.get("q") or "", q.get("a") or ""]
    parts += [str(t) for t in (rec.get("tags") or spec.get("tags") or [])]
    return "\n".join(p for p in parts if p)


def _bigrams(text):
    """中文按二元字组切，英文按词。中文用 FTS5 分词几乎不可用，自己来更准。"""
    out = set()
    for m in re.finditer(r"[\u4e00-\u9fff]+", text or ""):
        run = m.group(0)
        if len(run) == 1:
            out.add(run)
        for i in range(len(run) - 1):
            out.add(run[i:i + 2])
    for w in re.findall(r"[A-Za-z0-9_+#.-]{2,}", text or ""):
        out.add(w.lower())
    return out


def build_index(force=False):
    if not force and time.time() - _INDEX["built"] < 3:
        return _INDEX
    docs, bigrams, terms = {}, {}, {}
    for t in list_topics():
        rec = load_topic(t["id"])
        if not rec:
            continue
        text = _index_text(rec)
        docs[rec["id"]] = {"title": (rec.get("spec") or {}).get("title") or rec.get("question") or "",
                           "text": text,
                           "tags": rec.get("tags") or (rec.get("spec") or {}).get("tags") or [],
                           "createdAt": rec.get("createdAt") or 0}
        for bg in _bigrams(text):
            bigrams.setdefault(bg, set()).add(rec["id"])
        for n in (rec.get("spec") or {}).get("nodes") or []:
            lab = (n.get("label") or "").strip()
            if lab:
                terms.setdefault(lab.lower(), set()).add(rec["id"])
    _INDEX.update({"docs": docs, "bigrams": bigrams, "terms": terms, "built": time.time()})
    return _INDEX


def _snippet(text, q, width=44):
    idx = text.find(q)
    if idx < 0:
        # 退到第一个命中的二元组
        for bg in _bigrams(q):
            idx = text.find(bg)
            if idx >= 0:
                break
    if idx < 0:
        return text[:width * 2].replace("\n", " ")
    a = max(0, idx - width)
    b = min(len(text), idx + len(q) + width)
    return ("…" if a else "") + text[a:b].replace("\n", " ") + ("…" if b < len(text) else "")


def search_topics(q, limit=20):
    q = (q or "").strip()
    if not q:
        return []
    build_index()
    docs = _INDEX["docs"]
    bgs = _bigrams(q) or {q.lower()}
    cand = None
    for bg in bgs:
        ids = _INDEX["bigrams"].get(bg)
        if not ids:
            cand = set()
            break
        cand = set(ids) if cand is None else (cand & ids)
    if cand is None:
        cand = set()
    if not cand:                     # 整串子串兜底
        cand = {tid for tid, d in docs.items() if q in d["text"]}
    out = []
    for tid in cand:
        d = docs[tid]
        score = d["text"].count(q) * 3 if q in d["text"] else 0
        if q in d["title"]:
            score += 15
        score += sum(d["text"].count(bg) for bg in bgs)
        rec = load_topic(tid) or {}
        page = 0
        for i, st in enumerate((rec.get("spec") or {}).get("steps") or []):
            blob = (st.get("detail") or "") + (st.get("caption") or "")
            if q in blob or any(bg in blob for bg in bgs):
                page = i + 1
                break
        out.append({"id": tid, "title": d["title"], "tags": d["tags"],
                    "snippet": _snippet(d["text"], q), "page": page, "score": score})
    out.sort(key=lambda x: (-x["score"], -docs[x["id"]]["createdAt"]))
    return out[:limit]


def term_lookup(label, limit=30):
    build_index()
    key = (label or "").strip().lower()
    ids = _INDEX["terms"].get(key) or set()
    out = []
    for tid in ids:
        rec = load_topic(tid) or {}
        spec = rec.get("spec") or {}
        node = next((n for n in spec.get("nodes") or [] if (n.get("label") or "").lower() == key), None)
        page = 0
        for i, st in enumerate(spec.get("steps") or []):
            if node and node["id"] in (st.get("focus") or []):
                page = i + 1
                break
        out.append({"id": tid, "title": spec.get("title") or rec.get("question"),
                    "plain": (node or {}).get("plain") or "", "page": page})
    return out[:limit]


def stats():
    build_index()
    topics = list_topics()
    q = {"pass": 0, "revise": 0, "failed": 0, "pending": 0, "none": 0}
    tags, reviews, detail_n = {}, 0, 0
    for t in topics:
        rec = load_topic(t["id"]) or {}
        spec = rec.get("spec") or {}
        st = (rec.get("quality") or {}).get("status") or "none"
        q[st] = q.get(st, 0) + 1
        for tag in rec.get("tags") or spec.get("tags") or []:
            tags[tag] = tags.get(tag, 0) + 1
        reviews += len(rec.get("reviews") or [])
        if any(x.get("detail") for x in spec.get("steps") or []):
            detail_n += 1
    # 未来 7 天每天到期的篇数
    now = time.time()
    upcoming = []
    for d in range(7):
        day = time.strftime("%m-%d", time.localtime(now + d * 86400))
        upcoming.append({"date": day, "n": 0, "today": d == 0})
    for t in topics:
        rec = load_topic(t["id"]) or {}
        nxt = rec.get("nextReviewAt")
        if not nxt:
            continue
        offset = int((nxt - now) // 86400)
        if offset < 0:
            offset = 0
        if offset < 7 and (rec.get("spec") or {}).get("quiz"):
            upcoming[offset]["n"] += 1

    # 连续学习天数：从今天往回数，哪天有答题就 +1
    days = sorted({time.strftime("%Y-%m-%d", time.localtime(r.get("at") or 0))
                   for t in topics for r in ((load_topic(t["id"]) or {}).get("reviews") or [])})
    streak = 0
    cursor = now
    have = set(days)
    while True:
        key = time.strftime("%Y-%m-%d", time.localtime(cursor))
        if key in have:
            streak += 1
            cursor -= 86400
        else:
            break

    all_d = collect_doubts()
    dstat = {"open": len([x for x in all_d if x["status"] in ("open", "investigating")]),
             "stale": len([x for x in all_d if x.get("stale") and x["status"] == "open"]),
             "resolved": len([x for x in all_d if x["status"] in ("resolved", "accepted", "dropped")])}
    # 逾期：超过原间隔 1 倍还没复习的，算「欠得久」
    overdue, worst = [], None
    for t in topics:
        rec = load_topic(t["id"]) or {}
        nxt = rec.get("nextReviewAt") or 0
        iv = max(1, int(rec.get("intervalDays") or 1))
        if nxt and now > nxt + iv * 86400:
            late = (now - nxt) / 86400.0
            overdue.append(t["id"])
            if worst is None or late > worst[0]:
                worst = (late, (rec.get("spec") or {}).get("title") or rec.get("question"), t["id"])

    # 今日推荐：优先「最近答错」，其次「逾期最久」，都没有就给最久没碰的一篇
    focus = None
    weak = []
    for t in topics:
        rec = load_topic(t["id"]) or {}
        rs = rec.get("reviews") or []
        if rs and (rs[-1].get("finalScore") or 0) <= 1:
            weak.append(((rec.get("spec") or {}).get("title") or rec.get("question"), t["id"]))
    if weak:
        focus = {"kind": "weak", "title": weak[0][0], "id": weak[0][1],
                 "why": "上次自测没答对"}
    elif worst:
        focus = {"kind": "overdue", "title": worst[1], "id": worst[2],
                 "why": "已经逾期 %.0f 天" % worst[0]}
    elif due_list():
        d0 = due_list()[0]
        focus = {"kind": "due", "title": d0.get("title") or d0.get("question"), "id": d0.get("id"),
                 "why": "今天到期"}

    return {"topics": len(topics), "withDetail": detail_n, "due": len(due_list()),
            "reviews": reviews, "quality": q, "upcoming": upcoming, "streak": streak,
            "doubts": dstat, "overdue": len(overdue), "focus": focus,
            "tags": sorted(tags.items(), key=lambda kv: -kv[1])[:20],
            "pages": sum(len((load_topic(t["id"]) or {}).get("spec", {}).get("steps") or []) for t in topics)}


def handle_tags(b):
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    tags = [str(x).strip()[:12] for x in (b.get("tags") or []) if str(x).strip()][:8]
    rec["tags"] = tags
    write_rec(rec)
    return 200, {"ok": True, "tags": tags}


# ---------------- 追问：patch ----------------
def compact_spec(spec):
    """给模型看的精简版：只保留结构与页标题，不含正文。"""
    return {
        "title": spec.get("title"), "summary": spec.get("summary"),
        "tags": spec.get("tags") or [],
        "nodes": [{"id": n["id"], "label": n.get("label"), "plain": n.get("plain"),
                   "rank": n.get("rank", 0)} for n in spec.get("nodes") or []],
        "edges": [{"from": e["from"], "to": e["to"], "label": e.get("label")}
                  for e in spec.get("edges") or []],
        "steps": [{"caption": st.get("caption"), "focus": st.get("focus")}
                  for st in spec.get("steps") or []],
    }


def _clean_label(x, cap=12):
    return str(x or "").strip()[:cap]


def merge_patch(spec, patch, turn_id):
    """把 patch 合进 spec。返回 (spec, info)。只增结构，改动留日志。"""
    info = {"addedNodes": [], "addedEdges": 0, "addedSteps": [], "updatedNodes": [], "updatedSteps": [],
            "warnings": []}
    ids = {n["id"] for n in spec.get("nodes") or []}
    nodes = spec.get("nodes") or []
    edges = spec.get("edges") or []
    steps = spec.get("steps") or []

    # 新节点
    for n in (patch.get("addNodes") or [])[:3]:
        if not isinstance(n, dict):
            continue
        nid = re.sub(r"[^0-9a-zA-Z_-]", "", str(n.get("id") or ""))[:16] or ("n%d" % (len(nodes) + 1))
        while nid in ids:
            nid += "_2"
        ids.add(nid)
        try:
            rank = max(0, min(7, int(float(n.get("rank", len({x.get("rank", 0) for x in nodes}) )))))
        except (TypeError, ValueError):
            rank = 0
        nodes.append({"id": nid, "label": _clean_label(n.get("label")) or nid,
                      "plain": _clean_label(n.get("plain"), 20),
                      "rank": rank, "tone": norm_tone(n.get("tone")),
                      "origin": turn_id})
        info["addedNodes"].append(nid)

    # 新连线
    for e in (patch.get("addEdges") or [])[:8]:
        if not isinstance(e, dict):
            continue
        a, b = str(e.get("from") or ""), str(e.get("to") or "")
        if a in ids and b in ids and a != b:
            edges.append({"from": a, "to": b, "label": _clean_label(e.get("label"), 16)})
            info["addedEdges"] += 1
        else:
            info["warnings"].append("丢弃悬空连线 %s→%s" % (a, b))

    # 改节点文字
    for u in (patch.get("updateNodes") or [])[:4]:
        if not isinstance(u, dict):
            continue
        node = next((x for x in nodes if x["id"] == str(u.get("id"))), None)
        if not node:
            info["warnings"].append("要改的节点不存在")
            continue
        if node.get("editedBy") == "user":
            info["warnings"].append("「%s」是你手改过的，已跳过" % node.get("label"))
            continue
        if u.get("label"):
            node["label"] = _clean_label(u["label"])
        if u.get("plain"):
            node["plain"] = _clean_label(u["plain"], 20)
        info["updatedNodes"].append(node["id"])

    # 改旧页正文（写进答复的编辑日志）
    for u in (patch.get("updateSteps") or [])[:4]:
        if not isinstance(u, dict):
            continue
        try:
            idx = int(u.get("index"))
        except (TypeError, ValueError):
            continue
        if not (0 <= idx < len(steps)):
            info["warnings"].append("要改的页不存在")
            continue
        if steps[idx].get("editedBy") == "user":
            info["warnings"].append("第 %d 页你手改过，已跳过" % (idx + 1))
            continue
        new_detail = str(u.get("detail") or "").strip()[:900]
        if new_detail and new_detail != (steps[idx].get("detail") or ""):
            info.setdefault("edits", []).append({
                "stepIndex": idx, "before": (steps[idx].get("detail") or "")[:1200],
                "after": new_detail[:1200],
                "reason": str(u.get("reason") or "追问指出")[:120],
            })
            steps[idx]["detail"] = new_detail
            info["updatedSteps"].append(idx)

    # 新页
    for st in (patch.get("addSteps") or [])[:3]:
        if not isinstance(st, dict):
            continue
        focus = [f for f in (st.get("focus") or []) if f in ids][:6] or list(info["addedNodes"])[:2]
        if not focus:
            info["warnings"].append("新增页没有有效 focus，已跳过")
            continue
        steps.append({"caption": _clean_label(st.get("caption"), 80),
                      "focus": focus,
                      "detail": str(st.get("detail") or "")[:900],
                      "points": [str(x)[:40] for x in (st.get("points") or []) if str(x).strip()][:5],
                      "turn": turn_id})
        info["addedSteps"].append(len(steps) - 1)

    if not nodes:
        raise ValueError("合并后没有节点")
    spec.update({"nodes": nodes, "edges": edges, "steps": steps})
    return spec, info


def validate_patch(patch, spec):
    """结构层面的硬门禁：越界、改动过大、空补丁都在这拦。"""
    if patch.get("outOfScope"):
        return "out_of_scope", str(patch.get("note") or "超出这张图的范围")
    adds = len(patch.get("addNodes") or [])
    new_steps = len(patch.get("addSteps") or [])
    upd = len(patch.get("updateSteps") or []) + len(patch.get("updateNodes") or [])
    if adds == 0 and new_steps == 0 and upd == 0:
        if patch.get("chatDetail"):
            return "chat_only", str(patch.get("chatDetail"))
        return "chat_only", str(patch.get("note") or "")
    existing = len(spec.get("nodes") or [])
    if existing >= 4 and (adds + upd) / float(existing) > 0.5:
        return "too_big", "这次改动超过现有图的一半，建议新开一篇"
    if adds == 0 and new_steps > 0 and upd == 0:
        return "ok", ""
    return "ok", ""


# ---------------- 话题边界：重新画 vs 追问 ----------------
# 只有带冒号的显式前缀才算「意图声明」。「重新画一张图，字号调大」是追问，不是新话题。
INTENT_NEW = re.compile(r"^(?:重新画|重画|新话题|换个话题|另起一篇|换一篇)\s*[：:]\s*")
INTENT_FOLLOW = re.compile(r"^(?:追问|接着问|顺着问|继续说)\s*[：:]\s*")


def split_intent(text):
    """从输入里拆出显式意图。返回 (正文, 'new' | 'follow' | '')。"""
    raw = str(text or "").strip()
    m = INTENT_NEW.match(raw)
    if m:
        return raw[m.end():].strip(), "new"
    m = INTENT_FOLLOW.match(raw)
    if m:
        return raw[m.end():].strip(), "follow"
    return raw, ""


def ask_followup(tid, question, force_follow=False):
    rec = load_topic(tid)
    if not rec:
        return None, "no such topic"
    spec = rec.get("spec") or {}
    if not (spec.get("steps")):
        return None, "这篇还没有图"
    turn_id = "t%d" % (len(rec.get("turns") or []) + 1)
    prompt = ("已有的图如下（JSON）：\n" + json.dumps(compact_spec(spec), ensure_ascii=False) +
              "\n\n学生的追问：" + question)
    if force_follow:
        prompt += ("\n\n（学生明确说了这是追问，要留在这张图里：不要输出 outOfScope。"
                   "确实超出这张图的部分，就用 chatDetail 写文字回答，图只补真正相关的节点。）")
    raw = call_pi(prompt, system=FOLLOWUP_SYSTEM, timeout=CFG["timeout"])
    try:
        patch = extract_json(raw)
    except Exception:
        # 模型偶尔把 JSON 写坏：带上错误回喂重试一次
        retry = prompt + chr(10) + chr(10) + ("（你上一次的输出不是合法 JSON。请只输出一个 JSON 对象。）")
        raw2 = call_pi(retry, system=FOLLOWUP_SYSTEM, timeout=CFG["timeout"])
        patch = extract_json(raw2)
    if not isinstance(patch, dict):
        return {"kind": "error", "message": "模型这次没给出可用的改动，再问一次"}, None
    kind, msg = validate_patch(patch, spec)
    if kind in ("out_of_scope", "too_big") and force_follow:
        # 说了追问就一定要有答案：不动图，改成文字回答，不把问题丢回给用户
        text = str(patch.get("chatDetail") or patch.get("note") or msg or "").strip()
        head = ("这一问超出这张图的范围，" if kind == "out_of_scope"
                else "这次改动超过现有图的一半，")
        answer = head + "按你的要求留在这篇，只做文字回答。\n\n" + (text or "（模型没给出文字内容）")
        rec.setdefault("turns", []).append({"id": turn_id, "q": question, "at": time.time(),
                                            "kind": "chat", "answer": answer[:2000],
                                            "forcedFollow": True})
        write_rec(rec)
        return {"kind": "chat", "turnId": turn_id, "answer": answer,
                "note": "按追问处理，未动图"}, None
    if kind == "out_of_scope":
        return {"kind": "out_of_scope", "message": msg}, None
    if kind == "too_big":
        return {"kind": "too_big", "message": msg}, None
    if kind == "chat_only":
        rec.setdefault("turns", []).append({"id": turn_id, "q": question, "at": time.time(),
                                            "kind": "chat", "answer": msg[:2000]})
        write_rec(rec)
        return {"kind": "chat", "turnId": turn_id, "answer": msg, "note": patch.get("note") or ""}, None

    new_spec, info = merge_patch(spec, patch, turn_id)
    rec["spec"] = new_spec
    rec["updatedAt"] = time.time()
    rec.setdefault("turns", []).append({
        "id": turn_id, "q": question, "at": time.time(), "kind": "patch",
        "patch": patch, "addedNodes": info["addedNodes"], "addedSteps": info["addedSteps"],
        "note": patch.get("note") or "",
    })
    for e in info.get("edits") or []:
        rec.setdefault("edits", []).append(dict(e, at=time.time(), source="turn", turnId=turn_id))
    write_rec(rec)
    return {"kind": "patch", "turnId": turn_id, "spec": new_spec, "info": info,
            "note": patch.get("note") or ""}, None


def quality_new_steps(tid, turn_id, indexes, question):
    """只审这次新增的页，问题直接修订，写进 edits。"""
    if not indexes:
        return
    rec = load_topic(tid) or {}
    spec = rec.get("spec") or {}
    steps = spec.get("steps") or []
    sub = {"title": spec.get("title"), "summary": spec.get("summary"),
           "steps": [steps[i] for i in indexes if 0 <= i < len(steps)],
           "quiz": [], "nodes": spec.get("nodes"), "edges": spec.get("edges")}
    if not sub["steps"]:
        return
    try:
        with _PI_GATE:
            res = critic_review(sub, question, load_settings()["quality"]["model"])
    except Exception as e:
        sys.stderr.write("[fu-critic-fail] %s\n" % err_brief(e))
        return
    issues = res.get("issues") or []
    blocking = []
    for it in issues:
        base = indexes[min(max(it["page"] - 1, 0), len(indexes) - 1)]
        blocking.append(dict(it, page=base + 1))
    if not blocking:
        return
    if not load_settings()["quality"]["autoRevise"]:
        _set_quality(tid, status="revise", issues=blocking, scores=res.get("scores"),
                     criticModel=res.get("model"), rubric=RUBRIC, revised=False)
        return
    try:
        with _PI_GATE:
            fixes = revise_details(spec, blocking, question)
        if fixes:
            with lock_for(tid):
                rec2 = load_topic(tid) or {}
                st2 = (rec2.get("spec") or {}).get("steps") or []
                for f in fixes:
                    idx = f["page"] - 1
                    if not (0 <= idx < len(st2)):
                        continue
                    if st2[idx].get("editedBy") == "user":
                        continue
                    rec2.setdefault("edits", []).append({
                        "at": time.time(), "source": "critic", "turnId": turn_id, "stepIndex": idx,
                        "before": (st2[idx].get("detail") or "")[:1200],
                        "after": (f["detail"] or "")[:1200], "reason": "追问后的新页被质检指出问题",
                    })
                    st2[idx]["detail"] = f["detail"]
                    if f.get("points"):
                        st2[idx]["points"] = f["points"]
                rec2["updatedAt"] = time.time()
                write_rec(rec2)
        _set_quality(tid, status="revise", issues=blocking, scores=res.get("scores"),
                     criticModel=res.get("model"), rubric=RUBRIC, revised=bool(fixes))
    except Exception as e:
        sys.stderr.write("[fu-revise-fail] %s\n" % err_brief(e))


# ---------------- 笔记与复盘 ----------------
def atomic_write_json(path, obj):
    """先写临时文件再 os.replace：断电/崩溃不会留下半个 JSON。"""
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def quarantine(path):
    """坏文件挪进 corrupt/，别让它拖垮整个列表。"""
    try:
        dst = os.path.join(CORRUPT_DIR, os.path.basename(path) + ".bad")
        os.replace(path, dst)
        sys.stderr.write("[corrupt] 已隔离 %s\n" % dst)
        return dst
    except Exception as e:
        sys.stderr.write("[corrupt-fail] %s\n" % err_brief(e))
        return None


def write_rec(rec):
    atomic_write_json(topic_path(rec["id"]), rec)
    try:
        export_note(rec)
    except NameError:
        pass
    try:
        _INDEX["built"] = 0        # 让检索索引下次调用时重建
    except NameError:
        pass
    return rec


def to_markdown(rec):
    spec = rec.get("spec") or {}
    nm = {}
    for n in spec.get("nodes") or []:
        nm[n["id"]] = n
    L = ["# " + (spec.get("title") or rec.get("question") or "未命名"), ""]
    if spec.get("summary"):
        L += ["> " + spec["summary"], ""]
    L.append("- 原始问题：" + (rec.get("question") or ""))
    L.append("- 生成时间：" + time.strftime("%Y-%m-%d %H:%M", time.localtime(rec.get("createdAt") or time.time())))
    if rec.get("reviews"):
        L.append("- 已复盘：%d 次（最近 %s）" % (
            len(rec["reviews"]),
            time.strftime("%Y-%m-%d", time.localtime(rec["reviews"][-1]["at"]))))
    L += ["", "## 分页讲解"]
    for i, st in enumerate(spec.get("steps") or [], 1):
        heads = [nm[x]["label"] for x in (st.get("focus") or []) if x in nm]
        L += ["", "### 第 %d 页 · %s" % (i, "、".join(heads) or "总览"), ""]
        if st.get("caption"):
            L += ["**%s**" % st["caption"], ""]
        if st.get("detail"):
            L += [st["detail"], ""]
        for pt in st.get("points") or []:
            L.append("- " + pt)
    if spec.get("nodes"):
        L += ["", "## 术语"]
        for n in spec["nodes"]:
            L.append("- **%s** — %s" % (n.get("label"), n.get("plain") or ""))
    if spec.get("edges"):
        L += ["", "## 关系"]
        for e in spec["edges"]:
            a = nm.get(e["from"], {}).get("label", e["from"])
            b = nm.get(e["to"], {}).get("label", e["to"])
            L.append("- %s → %s%s" % (a, b, ("（%s）" % e["label"]) if e.get("label") else ""))
    if spec.get("quiz"):
        L += ["", "## 自测"]
        for i, q in enumerate(spec["quiz"], 1):
            L += ["%d. %s" % (i, q["q"]), "   - 参考答案：%s" % q["a"]]
    if rec.get("myNote"):
        L += ["", "## 我的理解", "", rec["myNote"]]
    L += ["", "---", "由 Vibe-Pi 生成 · " + str(rec.get("id") or "")]
    return "\n".join(L)


def review_due(rec):
    nxt = rec.get("nextReviewAt") or 0
    return nxt <= time.time()


def handle_review(b):
    """复盘：有 answer 就自动评分；给了 selfScore（或旧的 score）就是覆盖/自评。

    返回里带评分明细，前端直接展示「几分、漏了什么、错在哪」。
    """
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    spec = rec.get("spec") or {}
    quiz = spec.get("quiz") or []
    try:
        qi = int(b.get("qIndex") or 0)
    except (TypeError, ValueError):
        qi = 0
    answer = str(b.get("answer") or "")[:2000]
    self_score = b.get("selfScore", b.get("score"))

    auto = None
    overrode = False
    over_round = None
    if self_score is None:
        if not (0 <= qi < len(quiz)):
            return 400, {"error": "no such question"}
        q = quiz[qi]
        auto = grade_answer(rec.get("question") or "", q.get("a") or "",
                            detail_context(spec), answer)
        if auto is None:                      # 模型不可用 → 请前端走自评
            return 200, {"ok": False, "source": "self",
                         "message": "自动评分不可用，请自评"}
        score, source = auto["score"], "auto"
    else:
        try:
            score = int(self_score)
        except (TypeError, ValueError):
            return 400, {"error": "selfScore must be 1-3"}
        if score not in (1, 2, 3):
            return 400, {"error": "selfScore must be 1-3"}
        source = "self"
        # 刚被自动评过 → 视为覆盖，改那一条而不是新增
        for r in reversed(rec.get("reviews") or []):
            if r.get("qIndex") == qi and r.get("auto") and time.time() - r.get("at", 0) < 900:
                r["override"] = True
                r["selfScore"] = score
                r["finalScore"] = score
                over_round = int(r.get("round") or 1)
                overrode = True
                break

    st = load_settings()
    prev = int(rec.get("intervalDays") or 0)
    ef = float(rec.get("ease") or st["review"]["ease"]["start"])
    # 覆盖评分时，排期要按被覆盖的那条所在的轮次重算，而不是「下一轮」
    rnd = int(rec.get("round") or 1) if over_round is None else int(over_round)

    if not overrode:
        entry = {"at": time.time(), "qIndex": qi, "answer": answer, "round": rnd,
                 "auto": auto, "selfScore": None if auto else score,
                 "override": False, "finalScore": score, "source": source,
                 "policy": None}
        rec.setdefault("reviews", []).append(entry)

    # 一轮多题时，排期只在这一轮答齐之后做一次，用这一轮的平均分。
    # 以前是每题都排一次，最后由最后一题决定间隔（答得再好也可能被打回「明天」）。
    total_q = len(quiz)
    answered = {int(r.get("qIndex") or 0) for r in rec.get("reviews") or []
                if int(r.get("round") or 1) == rnd}
    complete = total_q == 0 or len(answered) >= total_q
    scheduled = False
    days, ef_now = prev, ef
    if complete:
        scores = [int(r.get("finalScore") or r.get("score") or 0) for r in rec.get("reviews") or []
                  if int(r.get("round") or 1) == rnd]
        scores = [x for x in scores if x in (1, 2, 3)]
        avg = (sum(scores) / float(len(scores))) if scores else 1.0
        avg_score = 3 if avg >= 2.5 else (2 if avg >= 1.5 else 1)
        st["_reviewCount"] = max(0, rnd - 1)          # 本次之前的完整轮数
        algo = str((st.get("review") or {}).get("algorithm") or "fsrs")
        if algo == "fsrs":
            prev_state = rec.get("fsrs") if isinstance(rec.get("fsrs"), dict) else {}
            last = float(prev_state.get("last") or 0)
            elapsed = ((time.time() - last) / 86400.0) if last else 0.0
            days, fstate, r_now = fsrs.schedule(
                prev_state, avg_score + 1, elapsed,
                retention=float(st["review"].get("retention") or 0.9),
                max_days=int(st["review"].get("maxInterval") or 365))
            fstate["last"] = time.time()
            rec["fsrs"] = fstate
            policy_extra = {"algorithm": "fsrs", "stability": fstate["s"],
                            "difficulty": fstate["d"], "retrievability": r_now}
        else:
            days, ef_now = next_interval(avg_score, prev, ef, st)
            policy_extra = {"algorithm": "sm2"}
        rec["ease"] = ef_now
        rec["policy"] = {"days": days, "ease": ef_now, "rubric": RUBRIC, **policy_extra,
                         "round": rnd, "avg": round(avg, 2), "avgScore": avg_score,
                         "answers": len(scores)}
        rec["intervalDays"] = days
        rec["nextReviewAt"] = time.time() + days * 86400
        rec["round"] = max(int(rec.get("round") or 1), rnd + 1)
        for r in rec.get("reviews") or []:
            if int(r.get("round") or 1) == rnd:
                r["policy"] = {"days": days, "ease": ef_now}
        scheduled = True
    else:
        rec["round"] = rnd
        rec["pendingRound"] = {"round": rnd, "answered": len(answered), "total": total_q}
    write_rec(rec)

    out = {"ok": True, "source": source, "score": score, "round": rnd,
           "scheduled": scheduled, "answered": len(answered), "total": total_q,
           "reviews": len(rec.get("reviews") or []), "override": overrode}
    if scheduled:
        out.update({"intervalDays": days, "nextReviewAt": rec["nextReviewAt"],
                    "policy": rec.get("policy")})
    if auto:
        out.update({"verdict": auto["verdict"], "missing": auto["missing"],
                    "correction": auto["correction"], "covered": auto["covered"],
                    "rubric": auto["rubric"], "elapsed": auto["elapsed"]})
    return 200, out


def handle_expand(b):
    """旧记录只有 caption：让模型按现有骨架补 detail / points / quiz，不改结构。"""
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    spec = rec.get("spec") or {}
    skeleton = {
        "title": spec.get("title"),
        "summary": spec.get("summary"),
        "nodes": [{"id": n["id"], "label": n.get("label"), "plain": n.get("plain")} for n in spec.get("nodes") or []],
        "edges": [{"from": e["from"], "to": e["to"], "label": e.get("label")} for e in spec.get("edges") or []],
        "steps": [{"caption": st.get("caption"), "focus": st.get("focus")} for st in spec.get("steps") or []],
    }
    ask = ("下面这张讲解图的骨架已经定好，不要改动节点、连线与分页，只把每一页的正文补出来，并出题。\n"
           "只输出 JSON：{\"steps\": [{\"detail\": \"150-320 字，讲因果与易错点\", "
           "\"points\": [\"要点短语\"]}], \"quiz\": [{\"q\": \"问机制的问题\", \"a\": \"参考答案\"}]}\n"
           "steps 的条数必须与骨架里的 steps 一一对应（顺序相同，共 %d 条）。\n骨架：" % len(skeleton["steps"])
           + json.dumps(skeleton, ensure_ascii=False))
    raw = call_pi(ask)
    data = extract_json(raw)
    new_steps = data.get("steps") or []
    for i, st in enumerate(spec.get("steps") or []):
        add = new_steps[i] if i < len(new_steps) and isinstance(new_steps[i], dict) else {}
        st["detail"] = str(add.get("detail") or st.get("detail") or "")[:900]
        pts = add.get("points") or st.get("points") or []
        st["points"] = [str(x).strip()[:40] for x in pts if str(x).strip()][:5]
    quiz = []
    for q in (data.get("quiz") or [])[:6]:
        if isinstance(q, dict) and str(q.get("q") or "").strip() and str(q.get("a") or "").strip():
            quiz.append({"q": str(q["q"])[:120], "a": str(q["a"])[:500]})
    if quiz:
        spec["quiz"] = quiz
    rec["spec"] = spec
    rec["expandedAt"] = time.time()
    write_rec(rec)
    return 200, {"ok": True, "steps": len(new_steps), "quiz": len(quiz), "id": rec["id"]}


def handle_schedule(b):
    """手动指定这篇下次什么时候再问：days=几天后，或 at=ISO 时间。"""
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    now = time.time()
    days = b.get("days")
    at = b.get("at")
    if days is not None:
        try:
            days = float(days)
        except (TypeError, ValueError):
            return 400, {"error": "days must be number"}
        if not (0 <= days <= 3650):
            return 400, {"error": "days out of range"}
        nxt = now + days * 86400
    elif at:
        try:
            if isinstance(at, (int, float)):
                nxt = float(at)
                if nxt > 1e11:      # 毫秒
                    nxt /= 1000.0
            else:
                nxt = datetime.datetime.fromisoformat(str(at)).timestamp()
        except Exception:
            return 400, {"error": "bad at"}
    else:
        return 400, {"error": "need days or at"}
    rec["nextReviewAt"] = nxt
    rec["intervalDays"] = max(1, int(round((nxt - now) / 86400)))
    rec["manualSchedule"] = True
    rec.setdefault("scheduleLog", []).append({"at": now, "next": nxt, "by": "user"})
    write_rec(rec)
    return 200, {"ok": True, "nextReviewAt": nxt, "intervalDays": rec["intervalDays"]}


def handle_edit(b):
    """用户手改某一页正文：写回 spec，标 editedBy=user，并记进修订日志。"""
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    spec = rec.get("spec") or {}
    steps = spec.get("steps") or []
    try:
        idx = int(b.get("index"))
    except (TypeError, ValueError):
        return 400, {"error": "bad index"}
    if not (0 <= idx < len(steps)):
        return 400, {"error": "index out of range"}
    detail = str(b.get("detail") or "")[:6000]
    before = steps[idx].get("detail") or ""
    if detail == before:
        return 200, {"ok": True, "changed": False}
    steps[idx]["detail"] = detail
    steps[idx]["editedBy"] = "user"
    rec["updatedAt"] = time.time()
    rec.setdefault("edits", []).append({
        "at": time.time(), "source": "user", "stepIndex": idx,
        "before": before[:1200], "after": detail[:1200], "reason": "用户手改",
    })
    rec["edits"] = rec["edits"][-200:]
    write_rec(rec)
    return 200, {"ok": True, "changed": True, "editedAt": rec["updatedAt"]}


def handle_rollback(b):
    """把某一页回滚到最近一次改动之前（追加一条 rollback 记录，不删历史）。"""
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    try:
        idx = int(b.get("index"))
    except (TypeError, ValueError):
        return 400, {"error": "bad index"}
    steps = (rec.get("spec") or {}).get("steps") or []
    if not (0 <= idx < len(steps)):
        return 400, {"error": "index out of range"}
    edits = rec.get("edits") or []
    target = None
    for e in reversed(edits):
        if e.get("stepIndex") == idx and e.get("source") != "rollback":
            target = e
            break
    if not target:
        return 400, {"error": "no edit to roll back"}
    before, after = target.get("before") or "", steps[idx].get("detail") or ""
    steps[idx]["detail"] = before
    rec["updatedAt"] = time.time()
    rec.setdefault("edits", []).append({
        "at": time.time(), "source": "rollback", "stepIndex": idx,
        "before": after[:1200], "after": before[:1200], "reason": "回滚到上一版",
    })
    write_rec(rec)
    return 200, {"ok": True, "restored": before[:200]}


def handle_edits(b):
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    return 200, {"edits": rec.get("edits") or []}


def handle_mynote(b):
    rec = load_topic(str(b.get("id") or ""))
    if not rec:
        return 404, {"error": "no such topic"}
    rec["myNote"] = str(b.get("text") or "")[:8000]
    write_rec(rec)
    return 200, {"ok": True, "length": len(rec["myNote"])}


def sweep_candidates(limit=10):
    """挑今天该复检的：最近动过的 > 没质检过的 > 上次复检超过 7 天的。"""
    now = time.time()
    scored = []
    for t in list_topics():
        rec = load_topic(t["id"]) or {}
        spec = rec.get("spec") or {}
        if not (spec.get("steps") and any(st.get("detail") for st in spec["steps"])):
            continue
        q = rec.get("quality") or {}
        edited = float(rec.get("updatedAt") or rec.get("createdAt") or 0)
        checked = float(q.get("at") or 0)
        if q and now - checked < 12 * 3600:      # 12 小时内查过就不再重复查
            continue
        if now - edited < 86400:
            pri = 0                      # 刚动过，最先查
        elif not q:
            pri = 1                      # 从没查过
        elif now - checked > 7 * 86400:
            pri = 2                      # 太久没查
        else:
            continue
        scored.append((pri, -edited, t["id"]))
    scored.sort()
    return [tid for _, _, tid in scored[:limit]]


def run_sweep(limit=10, source="daily"):
    """跑一轮复检：逐篇核查，有问题就修订（写进 edits），记录结果。"""
    if load_settings().get("quality", {}).get("mode") == "off":
        return {"skipped": "quality off"}
    tids = sweep_candidates(limit)
    report = {"at": time.time(), "source": source, "checked": 0, "fixed": 0, "issues": 0, "items": []}
    for tid in tids:
        before = load_topic(tid) or {}
        try:
            quality_job(tid, before.get("question") or "")
        except Exception as e:
            sys.stderr.write("[sweep-fail] %s %s\n" % (tid, err_brief(e)))
            continue
        after = load_topic(tid) or {}
        q = after.get("quality") or {}
        n = len(q.get("issues") or [])
        report["checked"] += 1
        report["issues"] += n
        if q.get("revised"):
            report["fixed"] += 1
        report["items"].append({"id": tid, "title": (after.get("spec") or {}).get("title"),
                                "status": q.get("status"), "issues": n, "revised": bool(q.get("revised"))})
        _set_quality(tid, dailyCheck={"at": time.time(), "status": q.get("status"),
                                      "issues": n, "fixed": bool(q.get("revised")), "source": source})
    # 记录这一轮
    p = os.path.join(ROOT, "sweep.json")
    try:
        hist = json.load(open(p, encoding="utf-8"))
        if not isinstance(hist, list):
            hist = []
    except Exception:
        hist = []
    hist.append(report)
    hist = hist[-30:]
    atomic_write_json(p, hist)
    return report


def last_sweep_at():
    p = os.path.join(ROOT, "sweep.json")
    try:
        hist = json.load(open(p, encoding="utf-8"))
        return (hist[-1] or {}).get("at") or 0
    except Exception:
        return 0


def handle_sweep(b):
    try:
        limit = int(b.get("limit") or 10)
    except (TypeError, ValueError):
        limit = 10
    limit = max(1, min(30, limit))
    return 200, run_sweep(limit=limit, source="manual")


def sweep_history():
    p = os.path.join(ROOT, "sweep.json")
    try:
        hist = json.load(open(p, encoding="utf-8"))
        return hist if isinstance(hist, list) else []
    except Exception:
        return []


def handle_backfill_tags(b):
    """给没有标签的旧话题补标签：一次调用批量问，省额度。"""
    todo = []
    for t in list_topics():
        rec = load_topic(t["id"]) or {}
        if rec.get("tags") or (rec.get("spec") or {}).get("tags"):
            continue
        spec = rec.get("spec") or {}
        todo.append({"id": rec["id"], "title": spec.get("title"), "summary": spec.get("summary"),
                     "terms": [n.get("label") for n in (spec.get("nodes") or [])][:5]})
    if not todo:
        return 200, {"ok": True, "updated": 0, "message": "都有标签了"}
    prompt = ("给下面每个话题打 2-4 个标签：第一个是学科（物理/计算机/生物/数学/历史/生活常识…），"
              "后面是主题词（不超过 6 字）。只输出 JSON：{\"items\":[{\"id\":\"原样照抄\",\"tags\":[\"学科\",\"主题\"]}]}\n"
              + json.dumps(todo, ensure_ascii=False))
    raw = call_pi(prompt, model=CFG["grade_model"], timeout=90)
    data = extract_json(raw)
    mapping = {str(i.get("id")): [str(x).strip()[:12] for x in (i.get("tags") or [])][:4]
               for i in (data.get("items") or []) if isinstance(i, dict)}
    n = 0
    for tid, tags in mapping.items():
        rec = load_topic(tid)
        if rec and tags:
            rec["tags"] = tags
            rec.get("spec", {})["tags"] = tags
            write_rec(rec)
            n += 1
    return 200, {"ok": True, "updated": n, "total": len(todo)}


def due_list():
    out = []
    for t in list_topics():
        rec = load_topic(t["id"]) or {}
        if not (rec.get("spec") or {}).get("quiz"):
            continue
        if review_due(rec):
            out.append({"id": t["id"], "title": t.get("title") or t.get("question"),
                        "question": t.get("question"), "nextReviewAt": rec.get("nextReviewAt"),
                        "reviews": len(rec.get("reviews") or []),
                        "intervalDays": rec.get("intervalDays") or 0})
    return out


USAGE_CSS = """
body{max-width:820px;margin:0 auto;padding:36px 22px 80px;background:#fbfaf7;color:#23201c;
 font:15px/1.85 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
h1{font-size:26px;margin:0 0 6px}h2{font-size:19px;margin:34px 0 10px;padding-top:14px;border-top:1px solid #e6e1d8}
h3{font-size:16px;margin:22px 0 8px}
p{margin:10px 0}ul{margin:8px 0 8px 22px}li{margin:3px 0}
code{background:#f1ede6;padding:1px 5px;border-radius:4px;font-size:13px}
pre{background:#f6f3ee;border:1px solid #e6e1d8;border-radius:10px;padding:12px 14px;overflow:auto;font-size:13px;line-height:1.7}
table{border-collapse:collapse;margin:12px 0;font-size:13.5px;width:100%}
th,td{border:1px solid #e6e1d8;padding:6px 10px;text-align:left}th{background:#f6f3ee}
hr{border:none;border-top:1px solid #e6e1d8;margin:28px 0}
a{color:#2f6f61}strong{color:#1f4b41}
"""


def md_to_html(md):
    import html as _h
    out, i, lines = [], 0, md.splitlines()
    in_code = in_list = in_ol = False
    while i < len(lines):
        line = lines[i]
        if line.strip().startswith("```"):
            out.append("</ul>" if in_list else "")
            in_list = False
            if not in_code:
                out.append("<pre>")
                in_code = True
            else:
                out.append("</pre>")
                in_code = False
            i += 1
            continue
        if in_code:
            out.append(_h.escape(line))
            i += 1
            continue
        # 表格
        if line.startswith("|") and i + 1 < len(lines) and set(lines[i + 1].replace("|", "").strip()) <= set("-: "):
            if in_list:
                out.append("</ul>"); in_list = False
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            out.append("<table><tr>" + "".join("<th>%s</th>" % _h.escape(c) for c in cells) + "</tr>")
            i += 2
            while i < len(lines) and lines[i].startswith("|"):
                cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                out.append("<tr>" + "".join("<td>%s</td>" % _h.escape(c) for c in cells) + "</tr>")
                i += 1
            out.append("</table>")
            continue
        esc = _h.escape(line)
        import re as _re
        esc = _re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", esc)
        esc = _re.sub(r"`([^`]+)`", r"<code>\1</code>", esc)
        if line.startswith("# "):
            out.append("<h1>%s</h1>" % esc[2:])
        elif line.startswith("## "):
            out.append("<h2>%s</h2>" % esc[3:])
        elif line.startswith("### "):
            out.append("<h3>%s</h3>" % esc[4:])
        elif line.strip() == "---":
            out.append("<hr>")
        elif line.startswith("- "):
            if in_ol:
                out.append("</ol>"); in_ol = False
            if not in_list:
                out.append("<ul>"); in_list = True
            out.append("<li>%s</li>" % esc[2:])
        elif __import__("re").match(r"^\d+\.\s", line):
            if in_list:
                out.append("</ul>"); in_list = False
            if not in_ol:
                out.append("<ol>"); in_ol = True
            out.append("<li>%s</li>" % __import__("re").sub(r"^\d+\.\s+", "", esc))
        elif not line.strip():
            if in_list:
                out.append("</ul>"); in_list = False
            if in_ol:
                out.append("</ol>"); in_ol = False
        else:
            if in_list:
                out.append("</ul>"); in_list = False
            if in_ol:
                out.append("</ol>"); in_ol = False
            out.append("<p>%s</p>" % esc)
        i += 1
    if in_list:
        out.append("</ul>")
    if in_ol:
        out.append("</ol>")
    if in_code:
        out.append("</pre>")
    return "\n".join(out)


# ---------------- HTTP ----------------
class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *a):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % a))

    def _out(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.close_connection = True
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(data)
        except ConnectionError:   # 含 BrokenPipe / Reset / Aborted（Windows 10053）
            pass

    def _drain(self, cap=256 * 1024):
        """拒绝请求前把请求体读掉，否则直接 close 会发 RST（Windows 10053）。"""
        try:
            n = int(self.headers.get("Content-Length", "0") or 0)
        except Exception:
            n = 0
        n = min(n, cap)
        while n > 0:
            chunk = self.rfile.read(min(n, 8192))
            if not chunk:
                break
            n -= len(chunk)

    def _body(self):
        try:
            n = int(self.headers.get("Content-Length", "0") or 0)
        except Exception:
            n = 0
        if n <= 0 or n > 32 * 1024:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            return {}

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        path = u.path
        if path.startswith("/js/"):
            fp = os.path.normpath(os.path.join(HERE, path.lstrip("/")))
            if not fp.startswith(os.path.join(HERE, "js")) or not os.path.isfile(fp):
                self._drain()
                return self._out(404, {"error": "not found"})
            return self._out(200, open(fp, "rb").read(),
                             ctype="text/javascript; charset=utf-8")
        if path.startswith("/css/"):
            fp = os.path.normpath(os.path.join(HERE, path.lstrip("/")))
            base = os.path.join(HERE, "css")
            if not fp.startswith(base) or not os.path.isfile(fp):
                self._drain()
                return self._out(404, {"error": "not found"})
            return self._out(200, open(fp, "rb").read(),
                             ctype="text/css; charset=utf-8")
        if path.startswith("/vendor/"):
            fp = os.path.normpath(os.path.join(HERE, path.lstrip("/")))
            base = os.path.join(HERE, "vendor")
            if not fp.startswith(base) or not os.path.isfile(fp):
                return self._out(404, {"error": "not found"})
            ext = os.path.splitext(fp)[1].lower()
            ctype = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
                     ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
                     ".map": "application/json"}.get(ext, "application/octet-stream")
            try:
                with open(fp, "rb") as f:
                    data = f.read()
            except Exception:
                return self._out(404, {"error": "not found"})
            return self._out(200, data, ctype, {"Cache-Control": "public, max-age=86400"})
        if path in ("/", "/index.html"):
            try:
                return self._out(200, open(os.path.join(HERE, "index.html"), "rb").read(),
                                 "text/html; charset=utf-8",
                                 {"Content-Security-Policy":
                                  "default-src 'self'; img-src 'self' data: blob:; "
                                  "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; "
                                  "connect-src 'self'; frame-ancestors 'none'"})
            except Exception as e:
                sys.stderr.write("[static] %s\n" % e)
                return self._out(500, {"error": "index missing"})
        if path in ("/usage", "/usage.md", "/help"):
            try:
                md = open(os.path.join(HERE, "USAGE.md"), encoding="utf-8").read()
            except Exception:
                return self._out(404, {"error": "USAGE.md missing"})
            page = ("<!doctype html><meta charset=utf-8><meta name=viewport "
                    "content=\"width=device-width,initial-scale=1\"><title>Vibe-Pi 用法</title>"
                    "<style>" + USAGE_CSS + "</style>" + md_to_html(md))
            return self._out(200, page.encode("utf-8"), "text/html; charset=utf-8")
        if path == "/api/search":
            qs = urllib.parse.parse_qs(u.query)
            return self._out(200, {"q": (qs.get("q") or [""])[0],
                                   "results": search_topics((qs.get("q") or [""])[0])})
        if path.startswith("/api/term/"):
            label = urllib.parse.unquote(path[len("/api/term/"):])
            return self._out(200, {"term": label, "topics": term_lookup(label)})
        if path.startswith("/api/edits/"):
            rec = load_topic(path[len("/api/edits/"):])
            if not rec:
                return self._out(404, {"error": "no such topic"})
            return self._out(200, {"edits": rec.get("edits") or []})
        if path == "/api/notes/index":
            rebuild_notes_index()
            fp = os.path.join(NOTES_DIR, "INDEX.md")
            if not os.path.isfile(fp):
                return self._out(404, {"error": "no notes yet"})
            return self._out(200, open(fp, "rb").read(), "text/markdown; charset=utf-8")
        if path == "/api/notes/list":
            files = sorted(os.listdir(NOTES_DIR)) if os.path.isdir(NOTES_DIR) else []
            return self._out(200, {"dir": NOTES_DIR,
                                   "files": [f for f in files if f.endswith(".md")][:200]})
        if path == "/api/backup":
            return self._out(200, {"backups": list_backups()})
        if path == "/api/trash":
            return self._out(200, {"items": _trash_index()})
        if path == "/api/report":
            import report as _rep
            md, fp = _rep.weekly_report()
            return self._out(200, {"ok": True, "markdown": md, "file": fp})
        if path == "/api/doubts":
            return self._out(*handle_doubts(urllib.parse.parse_qs(u.query)))
        if path == "/api/courses":
            return self._out(200, {"courses": list_courses()})
        if path.startswith("/api/course/"):
            return self._out(*handle_course_get(path[len("/api/course/"):]))
        if path == "/api/plan":
            st = load_settings()
            return self._out(200, {"plan": st.get("plan")})
        if path == "/api/stats":
            return self._out(200, stats())
        if path == "/api/concepts":
            return self._out(200, {"concepts": list_concepts()})
        if path.startswith("/api/concept/"):
            c = load_concept(path[len("/api/concept/"):])
            if not c:
                return self._out(404, {"error": "no such concept"})
            rec = load_topic(c.get("topicId") or "") or {}
            return self._out(200, {"concept": c, "topic": {"id": rec.get("id"),
                                  "spec": rec.get("spec"), "reviews": rec.get("reviews") or [],
                                  "nextReviewAt": rec.get("nextReviewAt"),
                                  "intervalDays": rec.get("intervalDays")}})
        if path == "/api/topics":
            items = list_topics()
            return self._out(200, {"topics": items, "total": len(items)})
        if path.startswith("/api/topic/"):
            rec = load_topic(path.rsplit("/", 1)[-1])
            if not rec:
                return self._out(404, {"error": "no such topic"})
            return self._out(200, rec)
        if path.startswith("/api/quality/"):
            rec = load_topic(path[len("/api/quality/"):])
            if not rec:
                return self._out(404, {"error": "no such topic"})
            return self._out(200, {"id": rec.get("id"), "quality": rec.get("quality") or {"status": "off"}})
        if path == "/healthz":
            return self._out(200, {"ok": True, "version": VERSION,
                                   "uptime": round(time.time() - START_TIME),
                                   "topics": len(list_topics()), "model": CFG["model"],
                                   "dataDir": ROOT, "lastSweepAt": last_sweep_at(),
                                   "pid": os.getpid()})
        if path == "/api/sweep":
            hist = sweep_history()
            return self._out(200, {"last": last_sweep_at(), "candidates": sweep_candidates(),
                                   "history": hist[-5:]})
        if path == "/api/settings":
            return self._out(200, {"settings": load_settings(), "defaults": DEFAULT_SETTINGS})
        if path == "/api/due":
            return self._out(200, {"due": due_list()})
        if path.startswith("/api/note/"):
            tid = path[len("/api/note/"):]
            if tid.endswith(".md"):
                tid = tid[:-3]
            rec = load_topic(tid)
            if not rec:
                return self._out(404, {"error": "no such topic"})
            md = to_markdown(rec)
            return self._out(200, md.encode("utf-8"), "text/markdown; charset=utf-8",
                             {"Content-Disposition":
                              'attachment; filename="%s.md"' % (rec.get("id") or "note")})
        return self._out(404, {"error": "not found"})

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        if u.path not in ("/api/ask", "/api/clarify", "/api/node", "/api/concept/link", "/api/concept/unlink", "/api/concept/delete", "/api/review", "/api/mynote", "/api/expand",
                          "/api/settings", "/api/schedule", "/api/sweep", "/api/tags",
                          "/api/edit", "/api/rollback", "/api/notes/export",
                          "/api/backfill-tags", "/api/restyle", "/api/topic/meta", "/api/backup", "/api/delete", "/api/restore", "/api/purge", "/api/doubt", "/api/doubt/auto", "/api/doubt/update", "/api/course", "/api/course/learn",
                          "/api/course/link", "/api/unlink"):
            self._drain()
            return self._out(404, {"error": "not found"})
        # 闸门一：必须是 application/json（挡住 text/plain 这类无需预检的跨站请求）
        if not ct_is_json(self.headers.get("Content-Type")):
            self._drain()
            return self._out(415, {"error": "unsupported_media_type",
                                   "message": "只接受 application/json"})
        # 闸门二：Origin 只放行本机来源
        if not origin_ok(self.headers.get("Origin")):
            self._drain()
            return self._out(403, {"error": "forbidden_origin",
                                   "message": "跨站请求被拒绝"})
        b = self._body()
        if u.path == "/api/concept/link":
            return self._out(*handle_concept_link(b))
        if u.path == "/api/concept/delete":
            return self._out(*handle_concept_delete(b))
        if u.path == "/api/concept/unlink":
            return self._out(*handle_concept_unlink(b))
        if u.path == "/api/node":
            return self._out(*handle_node_note(b))
        if u.path == "/api/clarify":
            return self._out(*handle_clarify(b))
        if u.path == "/api/review":
            return self._out(*handle_review(b))
        if u.path == "/api/mynote":
            return self._out(*handle_mynote(b))
        if u.path == "/api/settings":
            try:
                st, notes = save_settings(b)
                return self._out(200, {"ok": True, "settings": st, "notes": notes})
            except Exception as e:
                return self._out(200, {"ok": False, "message": err_brief(e)})
        if u.path == "/api/schedule":
            return self._out(*handle_schedule(b))
        if u.path == "/api/sweep":
            return self._out(*handle_sweep(b))
        if u.path == "/api/tags":
            return self._out(*handle_tags(b))
        if u.path == "/api/edit":
            return self._out(*handle_edit(b))
        if u.path == "/api/rollback":
            return self._out(*handle_rollback(b))
        if u.path == "/api/delete":
            return self._out(*handle_delete(b))
        if u.path == "/api/restore":
            return self._out(*handle_restore(b))
        if u.path == "/api/purge":
            return self._out(*handle_purge(b))
        if u.path == "/api/doubt/auto":
            try:
                return self._out(*handle_doubt_auto(b))
            except Exception as e:
                sys.stderr.write("[doubt-auto-batch] %s\n" % err_brief(e))
                return self._out(200, {"ok": False, "message": "核查失败，稍后再试"})
        if u.path == "/api/doubt":
            return self._out(*handle_doubt_create(b))
        if u.path == "/api/doubt/update":
            return self._out(*handle_doubt_update(b))
        if u.path == "/api/backup":
            return self._out(*handle_backup(b))
        if u.path == "/api/topic/meta":
            return self._out(*handle_topic_meta(b))
        if u.path == "/api/restyle":
            return self._out(*handle_restyle(b))
        if u.path == "/api/course":
            try:
                return self._out(*handle_course_create(b))
            except subprocess.TimeoutExpired:
                return self._out(200, {"ok": False, "message": "生成超时，再试一次"})
            except Exception as e:
                sys.stderr.write("[course-create] %s\n" % err_brief(e))
                return self._out(200, {"ok": False, "message": "生成失败，再试一次"})
        if u.path == "/api/course/learn":
            try:
                return self._out(*handle_course_learn(b))
            except Exception as e:
                sys.stderr.write("[course-learn] %s\n" % err_brief(e))
                return self._out(200, {"ok": False, "message": "生成失败，再试一次"})
        if u.path == "/api/unlink":
            return self._out(*handle_unlink(b))
        if u.path == "/api/course/link":
            return self._out(*handle_course_link(b))
        if u.path == "/api/notes/export":
            try:
                n = export_all_notes()
                return self._out(200, {"ok": True, "exported": n, "dir": NOTES_DIR})
            except Exception as e:
                return self._out(200, {"ok": False, "message": err_brief(e)})
        if u.path == "/api/backfill-tags":
            try:
                return self._out(*handle_backfill_tags(b))
            except Exception as e:
                return self._out(200, {"ok": False, "message": err_brief(e)})
        if u.path == "/api/expand":
            try:
                return self._out(*handle_expand(b))
            except Exception as e:
                sys.stderr.write("[expand-error] %s\n" % err_brief(e))
                return self._out(200, {"error": "expand_failed", "message": "补详解失败了，再试一次"})
        q, intent = split_intent(b.get("question"))
        mode = str(b.get("mode") or "").strip().lower() or intent
        if mode not in ("new", "follow"):
            mode = ""
        if not q:
            return self._out(400, {"error": "empty question"})
        if len(q) > 300:
            return self._out(400, {"error": "question too long"})
        t0 = time.time()

        # mode=new 表示「重新画一篇」：不看 topicId，直接开新话题
        topic_id = "" if mode == "new" else str(b.get("topicId") or "").strip()
        if topic_id:
            try:
                with _PI_GATE:
                    res, err = ask_followup(topic_id, q, force_follow=(mode == "follow"))
            except subprocess.TimeoutExpired:
                return self._out(200, {"kind": "error", "message": "追问超时了，换个说法试试"})
            except Exception as e:
                sys.stderr.write("[followup-error] %s" % err_brief(e))
                return self._out(200, {"kind": "error", "message": "追问失败，再试一次"})
            if err:
                return self._out(404, {"error": err})
            if res["kind"] in ("out_of_scope", "too_big"):
                out = dict(res or {})
                out.update({"id": topic_id, "mode": mode or "auto"})
                return self._out(200, out)
            if res["kind"] == "chat":
                out = dict(res or {})
                out.update({"id": topic_id, "mode": mode or "auto",
                            "elapsed": round(time.time() - t0, 1)})
                return self._out(200, out)

            tid = topic_id
            new_idx = res["info"].get("addedSteps") or []
            if new_idx:
                threading.Thread(target=quality_new_steps,
                                 args=(tid, res["turnId"], new_idx, q), daemon=True).start()
            rec = load_topic(tid) or {}
            return self._out(200, {"id": tid, "kind": "patch", "turnId": res["turnId"],
                                   "mode": mode or "auto",
                                   "spec": rec.get("spec"), "info": res["info"],
                                   "note": res.get("note") or "",
                                   "turns": rec.get("turns") or [],
                                   "quality": rec.get("quality"),
                                   "elapsed": round(time.time() - t0, 1)})
        answers = b.get("answers") if isinstance(b.get("answers"), list) else []
        q_for_model = compose_answers(q, answers)
        try:
            with _PI_GATE:
                spec, warns, attempts = ask_model(q_for_model)
        except subprocess.TimeoutExpired:
            sys.stderr.write("[pi-timeout] %s\n" % q[:60])
            return self._out(200, {"error": "timeout", "message": "模型超时了，换个小一点的问题试试"})
        except Exception as e:
            sys.stderr.write("[pi-error] %s\n" % err_brief(e))
            return self._out(200, {"error": "upstream_unavailable",
                                   "message": "模型两次都没给出可用的 JSON"})
        tid = save_topic(spec, q)
        if answers:
            try:
                rec0 = load_topic(tid) or {}
                rec0["clarify"] = [{"q": str(a.get("q"))[:80], "a": str(a.get("a"))[:200]}
                                   for a in answers[:3] if isinstance(a, dict) and a.get("a")]
                write_rec(rec0)
            except Exception as e:
                sys.stderr.write("[clarify-save-fail] %s\n" % err_brief(e))
        for u in (spec.get("unsure") or [])[:3]:
            try:
                add_doubt(tid, (u.get("text") or "") if isinstance(u, dict) else str(u),
                          source="model", page=(u.get("page") if isinstance(u, dict) else None))
            except Exception:
                pass
        try:
            start_quality(tid, q, spec)
        except Exception as e:
            sys.stderr.write("[quality-start-fail] %s\n" % err_brief(e))
        try:
            cid = create_concept_from_topic(tid, spec, q)
        except Exception as e:
            sys.stderr.write("[concept-create-fail] %s\n" % err_brief(e))
            cid = None
        fresh = load_topic(tid) or {}
        return self._out(200, {"id": tid, "conceptId": cid,
                               "spec": spec, "warnings": warns, "attempts": attempts,
                               "quality": fresh.get("quality"),
                               "turns": fresh.get("turns") or [],
                               "tags": fresh.get("tags") or [],
                               "elapsed": round(time.time() - t0, 1)})


def scan_corrupt():
    bad = 0
    for fn in os.listdir(TOPICS):
        if not fn.endswith(".json"):
            continue
        p = os.path.join(TOPICS, fn)
        try:
            with open(p, encoding="utf-8") as f:
                json.load(f)
        except Exception:
            quarantine(p)
            bad += 1
    if bad:
        sys.stderr.write("[startup] 隔离了 %d 个坏文件，见 %s\n" % (bad, CORRUPT_DIR))
    return bad


def main():
    scan_corrupt()
    if not os.path.isfile(pi_cli()):
        print("[warn] 找不到 pi：%s  —— 先跑 npm i -g @earendil-works/pi-coding-agent" % pi_cli(), file=sys.stderr)
    srv = ThreadingHTTPServer((CFG["host"], CFG["port"]), H)
    print("[ok] http://%s:%d  model=%s  data=%s" % (CFG["host"], CFG["port"], CFG["model"], ROOT))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n[bye]")


if __name__ == "__main__":
    main()
