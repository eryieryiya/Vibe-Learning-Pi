"""fsrs.py · FSRS-4.5 调度器（Free Spaced Repetition Scheduler）

为什么换掉 SM-2：
SM-2 只看「上次间隔 × 难度系数」，同一张卡连对三次就一路拉长；
FSRS 用 DSR 模型分别记难度 D 与稳定度 S，按「此刻还记得的概率 R」决定下次间隔，
对同一份答题记录给出的间隔更贴合遗忘曲线。参数用社区默认值，不做在线拟合。

公式来源：open-spaced-repetition/awesome-fsrs wiki · The Algorithm（FSRS-4.5 一节）。
"""

from math import exp, pow

W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031,
     1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755]

DECAY = -0.5
FACTOR = 19.0 / 81.0
S_MIN, S_MAX = 0.1, 36500.0
D_MIN, D_MAX = 1.0, 10.0


def retrievability(elapsed_days, stability):
    """距今 elapsed_days 天，稳定度 S 的卡还记得的概率。"""
    if stability <= 0:
        return 0.0
    t = max(0.0, float(elapsed_days))
    return pow(1.0 + FACTOR * t / stability, DECAY)


def interval_for(retention, stability, max_days=365):
    """要保住 retention 的记住概率，间隔应是几天。"""
    r = min(0.99, max(0.70, float(retention)))
    days = stability / FACTOR * (pow(r, 1.0 / DECAY) - 1.0)
    return int(max(1, min(max_days, round(days))))


def init_state(grade):
    """第一次评分后的 (S, D)。grade: 1 again ～ 4 easy。"""
    g = int(max(1, min(4, grade)))
    s = max(S_MIN, min(S_MAX, W[g - 1]))
    d = _clamp(W[4] - (g - 3) * W[5], D_MIN, D_MAX)
    return s, d


def _clamp(x, lo, hi):
    return max(lo, min(hi, x))


def review(state, grade, elapsed_days):
    """按这次评分更新记忆状态。

    state: {"s": 稳定度, "d": 难度, "reps": 次数, "lapses": 遗忘次数}
    grade: 1 again / 2 hard / 3 good / 4 easy
    返回新的 state 与本次的 retrievability。
    """
    g = int(max(1, min(4, grade)))
    st = dict(state or {})
    reps = int(st.get("reps") or 0)
    s = float(st.get("s") or 0.0)
    d = float(st.get("d") or 0.0)

    if reps == 0 or s <= 0:
        s2, d2 = init_state(g)
        r = 1.0
    else:
        r = retrievability(elapsed_days, s)
        if g == 1:
            s2 = (W[11] * pow(d, -W[12]) * (pow(s + 1.0, W[13]) - 1.0)
                  * exp(W[14] * (1.0 - r)))
            st["lapses"] = int(st.get("lapses") or 0) + 1
        else:
            hard = W[15] if g == 2 else 1.0
            easy = W[16] if g == 4 else 1.0
            inc = (exp(W[8]) * (11.0 - d) * pow(s, -W[9])
                   * (exp(W[10] * (1.0 - r)) - 1.0) * hard * easy)
            s2 = s * (1.0 + max(0.0, inc))
        d2 = _clamp(W[7] * W[4] + (1.0 - W[7]) * (d - W[6] * (g - 3)), D_MIN, D_MAX)

    st["s"] = round(_clamp(s2, S_MIN, S_MAX), 3)
    st["d"] = round(d2, 3)
    st["reps"] = reps + 1
    st["grade"] = g
    return st, round(r, 4)


def schedule(rec_state, grade, elapsed_days, retention=0.9, max_days=365):
    """一次评分 → (下次间隔天数, 新状态, 本次回想概率)。"""
    st, r = review(rec_state, grade, elapsed_days)
    return interval_for(retention, st["s"], max_days), st, r
