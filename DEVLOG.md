# Vibe-Pi 开发日志

最后更新：2026-12-07 11:05（UTC+8）
维护者：Hermes
版本：2.0

---

## 1. 项目在哪里

| 项 | 位置 |
|---|---|
| 代码目录 | 本仓库根目录（`vibe-pi/`） |
| 数据目录 | `~/.vibe-pi`（随用户目录，独立于代码） |
| 服务地址 | `http://127.0.0.1:8770`（只监听回环，不外露） |
| 启动入口 | `启动 Vibe-Pi.vbs` → `daemon.py` → 常驻 `server.py` |
| 开机自启 | `启用开机自启.bat`（登录快捷方式 + pythonw） |
| 版本管理 | **无 git**，本地文件直接维护 |
| 构建 | **无构建**。原生 ES Modules + 纯 Python 标准库 |

目录内约 7,600 行代码，无第三方 Python 依赖；前端依赖只有 `vendor/` 下的 marked / KaTeX / DOMPurify（离线可用）。

---

## 2. 当前状态（2026-12-07）

```
/healthz  ok · version 2.0 · pid 183812 · host 127.0.0.1:8770
数据      topics 0 · courses 0 · notes 0 · trash 0 · reviews 0
自检      python selfcheck.py → 140 passed, 0 failed
设置      默认（首次间隔 1/3/7 天，ease 2.5，上限 60 天）
备份      无。旧备份已按要求彻底删除，当前不存在任何数据副本
```

数据在 2026-12-07 11:00 被完全清空（清空前曾打包备份，随后按用户要求删除备份文件）。目录结构由服务启动时自动重建。

**已知限制**

- 单用户、单机、无鉴权。设计如此，不要加登录。
- 无测试框架，只有 `selfcheck.py`（结构化断言，覆盖 HTML 结构、接口、算法用例）。
- 移动端未适配。
- 模型调用依赖 `opencode-go`，离线时生成不可用，但已读内容与复习排期不受影响。

---

## 3. 代码构成

| 文件 | 行数 | 职责 |
|---|---|---|
| `server.py` | 3,311 | HTTP 服务、全部 `/api/*`、提示词、评分、质检、排期、备份 |
| `js/app.js` | 2,062 | 前端主程序：渲染、分页、检索、自测、闭环条、向导调用 |
| `index.html` | 870 | 外壳与全部样式（约 49 KB） |
| `selfcheck.py` | 612 | 140 项结构化自检 |
| `daemon.py` | 384 | 守护：探活、退避重启、每日清扫、整理、提醒、周报 |
| `js/tour.js` | 78 | 八步使用向导 |
| `js/core.js` | 26 | `$ / esc / openModal / closeModal / apiGet / apiPost` |
| `organize.py` | 141 | 概念卡生成、同术语异说检测 |
| `report.py` | 107 | 周报与 Windows 气泡通知 |
| `migrate_v2.py` | — | 旧数据升 v2（补 turns/edits/reviews 字段） |
| `DESIGN-*.md` | 5 份 | 设计文档：闭环、评分质检、课程层、v2 检索笔记 |

前端加载方式是 `<script type="module" src="/js/app.js">`，`js/package.json` 只声明 `{"type":"module"}` 供 `node --check` 体检。**不要引入打包器**——双击启动、断网可用是这个项目的前提。

---

## 4. 业务逻辑

### 4.1 六个核心对象

| 对象 | 载体 | 说明 |
|---|---|---|
| 话题 topic | `~/.vibe-pi/topics/<id>.json` | 一次提问的全部产物，最大的对象 |
| 步骤 step | topic 内 `spec.steps[]` | 讲解的每一页：`caption / focus / detail / points` |
| 节点 node | topic 内 `spec.nodes[]` | 结构图的元件：`id / label / plain / x / y` |
| 课程 course | `~/.vibe-pi/courses/<id>.json` | 概念 DAG：8–16 个概念、依赖边、rank 分层 |
| 疑点 doubt | topic 内 `doubts[]` | 一等对象，有自己的状态机 |
| 复习项 review | topic 内 `reviews[]` | 每次答题一条，带评分与排期结果 |

### 4.2 一个话题从生到熟

```
提问 → 生成（骨架 + 讲解 + 自测题） → 阅读
   → 核验（critic 独立审） → 自测（模型判分） → 写下自己的理解
   → 排期（下次什么时候问） → 复盘答题 → 修订（发现旧错就改）
```

对应到界面上那条闭环条：

```
学 读 5/5 · 验 已核验 · 测 已答 4/4 · 记 有我的理解 · 复 3 天后
```

五个 chip 各自可点：补详解 / 看核查 / 开始自测 / 写笔记 / 改期。

**状态机**

| 维度 | 取值 |
|---|---|
| 详解 | 只有标题 → 有 detail → 补齐（`expandedAt`） |
| 核验 | 未核查 → 核查中 → 已核验 / 已修订 / 核查失败 |
| 自测 | 0 题 → 已答 x/y → 全部答完 |
| 笔记 | 空 → `myNote` 有内容 |
| 复习 | 未排期 → 已排期 → 到期 → 答完重排 |

**掌握度（体系节点用）**

```
none 未学 / new 学过未测 / weak 薄弱(<1.5) / learning 巩固中(1.5–2.5) / mastered 已掌握(≥2.5)
```

未决疑点存在时，任何情况下都不判「已掌握」。

### 4.3 排期算法

自写的 SM-2 变体，每次答题后重算该话题的下次时间：

```
第一次：1 分 → 1 天   2 分 → 3 天   3 分 → 7 天
之后：  1 分 → 回到 1 天
        2 分 → 上次间隔 × 1.2
        3 分 → 上次间隔 × ease（初始 2.5，最低 1.3）
ease：  1 分 -0.3，2 分 -0.15
上限：  60 天
```

用户可选四档计划（`plan.mode`）：`auto`（默认，走上面算法）/ `relaxed [3,7,16,35,60]` / `steady [1,3,7,15,30,60]` / `dense [1,2,4,8,16,32]` / `custom`（自填数组）。提醒时间与周几也可配。

**注意**：一轮多题复盘时，每题都会触发一次重排，最终间隔由最后一题决定。这是已知设计缺口，见第 8 节。

### 4.4 评分

- 交卷后由 `glm-5.3` 对照参考答案判 0–3 分，返回：分数、结论、漏掉的点、纠正内容。
- rubric 版本写死为 `v1`，记进每条 review，便于日后对齐。
- 模型不可用时前端自动切换到自评（1 没想起来 / 2 有卡顿 / 3 顺畅），自评会覆盖 15 分钟内同题的自动评分（记 `override`）。
- 评分超时 30 秒，生成超时 120 秒，并发 2。

### 4.5 质检（critic）

- 生成完自动跑一遍，用 `glm-5.3` 独立审，只标问题不改结构：`pass` 或 `revise`。
- `revise` 时自动修订一轮，旧版本存进 `edits[]`，界面上可「修订记录」回溯与回滚。
- 质检默认开、异步执行，不阻塞阅读。

### 4.6 疑点

四个来源：模型自述 `unsure`、质检标 `fact/vague`、自测 ≤1 分、手动添加。

```
open → investigating → resolved / accepted / dropped
```

- `resolved` 必须填写结论，否则接口返回 400。
- 未决疑点（`open` / `investigating`）阻断「已掌握」。
- 首页有「未决疑点」卡，闭环条外另有红色计数。

### 4.7 体系（课程层）

- 课程 = 概念 DAG：节点 8–16 个，带 `deps` 依赖边，按 rank 分 7 层左右。
- 每个概念可挂一个话题（`topicId`），学完即从灰变蓝。
- 生成讲解时会带体系上下文（「在《TCP/IP 体系》里学『分层模型』这个环节…」）。
- 点未学节点可以直接现生成，并自动回链。
- 界面上方有一条 `sysline`：体系名 · 第 n / N 个概念 · 进度条 · 移出体系。

### 4.8 文风自检

规则改编自 `KKKKhazix/human-writing`（MIT），按中文讲解文调整。扫描五类痕迹：

1. 翻案腔（「不是 A，而是 B」及变体）
2. 破折号
3. 路标词与黑话
4. 提示性冒号
5. 三项排比

命中 ≥4 处自动重写一轮（只改 `detail`，不动结构），结果记进 `spec.style{hits, before, fixed}`。也可手动点「润色」调 `/api/restyle`。

### 4.9 定时任务（daemon）

| 任务 | 时间 | 作用 |
|---|---|---|
| 探活与重启 | 每 20 秒 | 子进程死了按退避重启（1s 起，最长 30s） |
| `daily_sweep` | 每日 03:00 | 补排期、校对 `nextReviewAt`、清理过期缓存 |
| `weekly_organize` | 每周日 04:00 | 概念卡整理、同术语异说检测（`organize.last` 有 6 天守卫） |
| 到期提醒 | 按 `plan.remindAt`（默认 08:30） | Windows 气泡通知，遵守 `remindDays` |
| 疑点复检 | 随探活 | 未决疑点定期让模型复核，结论写回 `investigating` |

### 4.10 数据与恢复

```
~/.vibe-pi/
├── topics/     话题（权威数据）
├── courses/    课程 DAG
├── notes/      沉淀的 Markdown + concepts/ 概念卡 + INDEX.md / CONCEPTS.md
├── backups/    手动备份 zip（vibe-YYYYMMDD-HHMMSS.zip）
├── trash/      回收站（删除的话题可恢复）
├── logs/       daemon-*.log / server-*.log（按天）
├── corrupt/    读不动的 JSON 挪到这里，不静默丢弃
├── reports/    周报 week-YYYY-MM-DD.md
├── settings.json
└── sweep.json
```

- 删除 → 进回收站，可恢复或彻底删除；彻底删除会连带清掉概念卡与笔记。
- 备份命名带时间戳，恢复只覆盖同名文件，不删除多余（避免旧备份误伤新内容）。
- 备份接口对文件名做白名单校验，拒绝 `..` 路径穿越。

---

## 5. 接口地图（42 个路径字符串，含通配前缀）

| 分组 | 路径 |
|---|---|
| 话题 | `/api/ask` `/api/topic/<id>` `/api/topic/meta` `/api/topics` `/api/delete` `/api/purge` `/api/search` `/api/tags` `/api/backfill-tags` |
| 编辑 | `/api/edit` `/api/edits/<id>` `/api/rollback` `/api/expand` `/api/restyle` |
| 评分 | `/api/review` `/api/schedule` `/api/due` `/api/stats` |
| 质检 | `/api/quality/<id>` |
| 笔记 | `/api/note/<id>` `/api/mynote` `/api/notes/list` `/api/notes/index` `/api/notes/export` |
| 疑点 | `/api/doubt` `/api/doubts` `/api/doubt/auto` `/api/doubt/update` |
| 体系 | `/api/courses` `/api/course/<id>` `/api/course/learn` `/api/course/link` `/api/unlink` `/api/term/<t>` |
| 数据 | `/api/backup` `/api/restore` `/api/trash` `/api/settings` `/api/plan` `/api/report` `/api/sweep` |

约定：新接口必须同时登记三处——POST 白名单、`do_POST` 分支、`do_GET` 分支。漏一处就是 404，这个坑已经踩过三次。

---

## 6. 关键实现约束（都是踩出来的）

1. **新接口三处登记**：白名单 + POST 分支 + GET 分支。
2. **daemon 新增的 `self.xxx_day` 必须在 `__init__` 初始化**，否则启动 20 秒后抛 AttributeError，异常冲出循环、`finally` 把子进程一起杀掉，表现为「每 20 秒死一次」。
3. **`pythonw` 下 `sys.stderr` 是 `None`**，任何写入都会炸。入口需兜底写文件。
4. **补丁改 HTML 后要验证 `<style>` 闭合**。曾因替换丢失 `</style>`，浏览器把整个 `<body>` 当 CSS 文本，页面全白。selfcheck 里已有结构守卫。
5. **flex 子块要显式 `width:100%`**，否则按内容收缩（SVG 会退回 300px）。断点 1600 / 1100 两处必须对齐。
6. **复盘后必须重读 `cur`**：`/api/review` 只改服务端，前端内存里的 `reviews / nextReviewAt` 不会自己变。`refreshCur()` 已在四处调用（自动评分后、自评后、整轮结束、改期后）。
7. 浏览器调试通道不稳，截图常超时。**以 DOM 测量为准**：`getBoundingClientRect`、`scrollHeight`、`innerText`。

---

## 7. 变更记录

### 2026-12-07

- **修复：复盘完成后界面状态不刷新。**
  - 现象：答完题，闭环条仍显示「已答 0/4」「今天该复习」。
  - 根因：`nextQuestion()` 只调 `loadDue()`，从未重新读取 `cur`。
  - 改动：`js/app.js` 新增 `refreshCur()`，在自动评分后、自评后、整轮结束、改期后四处调用；从首页进入的复盘结束后补 `renderHome()`。
  - 实测：`0/4 → 1/4 → 2/4 → 3/4 → 4/4`，`复` 从「今天该复习」变为「3 天后 / 明天」；首页到期数同步递减。
- **数据清空**：全部话题、课程、笔记、回收站、日志、设置重置；备份按要求彻底删除。

### 2026-12-06

- 检查 `GeographChangeV1_UI`（外部 Unity WebGL 包），产出检查报告，未改动对方文件。与本研究工作台无代码关系。

### 12-04 至 12-05

- 增删改查与分页（20 条/页）、回收站、今日推荐 `stats.focus`。
- 搜索按篇聚合、页码直达。
- 备份/恢复（`BACKUP_DIR`、zip-slip 防护）。
- 前端拆模块：`core` / `tour` / `app`，`server.py` 增加 `/js/` 静态路由。
- 使用向导 8 步、体系行、闭环条、专注模式（`F` 键）。
- 文风自检上线，三篇旧稿重写。

### 12-03 及更早

- v2 数据迁移（`turns / edits / reviews / course / doubts / style / myNote / quality`）。
- 疑点一等对象、概念整理、周报、学习计划自选。

---

## 8. 已知不足 / 待办

| # | 问题 | 影响 | 建议 |
|---|---|---|---|
| 1 | 一轮多题，每题都重排间隔，最终由最后一题决定 | 答得好也可能被最后一题打回「明天」 | 改为轮末按平均分排一次；需动 `handle_review` 的排期时机 |
| 2 | 定时提醒是否按 `remindAt` 真正弹过，未在界面验证 | 提醒可能形同虚设 | 下一轮先用日志确认触发，再看气泡 |
| 3 | 无 git，改动无历史 | 回退只能靠手工备份 | 若要长期维护，建本地仓库 |
| 4 | 移动端未适配 | 手机上布局挤压 | 明确不做，或做「仅阅读」模式 |
| 5 | 群桥接跨租户 @ 不渲染 | 群里只能纯文本点名 | 权限问题，非本项目能解 |
| 6 | 模型不可用时只能自评 | 评分标准漂移 | 已记录 `override`，可用于后续校准 |

---

## 9. 维护守则

1. 改完必跑 `python selfcheck.py`，要求 `140 passed, 0 failed`。
2. 前端改动后让浏览器 `Ctrl+F5`，普通刷新会命中模块缓存。
3. 不引入打包器、不引入框架、不改回环绑定、不动端口 8770。
4. 删数据可以，但先确认用户是否要备份；备份文件本身也要问过再删。
5. 任何「删 / 覆盖」操作前，先读一遍目标，再动手。
