#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Vibe-Pi 守护进程。

职责：
  1. 单实例：端口被占用就只开浏览器，不再起第二个
  2. 拉起 server.py 子进程；崩了指数退避重启（1/2/5/10/30 秒）
  3. 每 20 秒查一次 /healthz，连续 3 次失败就杀掉重启（卡死不退的场景）
  4. 日志按天切，保留 7 天
  5. 每天 03:00 跑一次内容复检；启动时若距上次超过 24 小时，补跑

启动：pythonw daemon.py   （无黑窗）
停止：Ctrl+C，或 python daemon.py --stop
"""
import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.request
import urllib.error
from datetime import datetime, timedelta
import sys as _sys
if _sys.stderr is None:  # pythonw 无控制台，所有日志写入会炸
    _sys.stderr = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'stderr.log'), 'a', encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.environ.get("VIBE_PI_HOME") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
LOG_DIR = os.path.join(DATA, "logs")
PID_FILE = os.path.join(DATA, "daemon.pid")
PORT = int(os.environ.get("PORT", "8770"))
HOST = os.environ.get("HOST", "127.0.0.1")
BASE = "http://%s:%d" % (HOST, PORT)
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

os.makedirs(LOG_DIR, exist_ok=True)


def log(msg):
    line = "%s %s\n" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), msg)
    sys.stderr.write(line)
    try:
        with open(os.path.join(LOG_DIR, "daemon-%s.log" % datetime.now().strftime("%Y%m%d")),
                  "a", encoding="utf-8") as f:
            f.write(line)
    except Exception:
        pass


def port_open(host=HOST, port=PORT, timeout=0.6):
    s = socket.socket()
    s.settimeout(timeout)
    try:
        return s.connect_ex((host, port)) == 0
    finally:
        s.close()


# 显式绕开系统代理：健康检查打的是回环地址，走代理必挂
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def http_get(path, timeout=5):
    with _OPENER.open(BASE + path, timeout=timeout) as r:
        return json.loads(r.read())


def http_post(path, body, timeout=600):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                headers={"Content-Type": "application/json"}, method="POST")
    with _OPENER.open(req, timeout=timeout) as r:
        return json.loads(r.read())


def open_browser():
    url = BASE + "/"
    try:
        if os.name == "nt":
            os.startfile(url)
        else:
            subprocess.Popen(["xdg-open", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception as e:
        log("打开浏览器失败：%s" % e)


def rotate_logs(keep_days=7):
    cutoff = datetime.now() - timedelta(days=keep_days)
    for fn in os.listdir(LOG_DIR):
        if not fn.endswith(".log"):
            continue
        p = os.path.join(LOG_DIR, fn)
        try:
            if datetime.fromtimestamp(os.path.getmtime(p)) < cutoff:
                os.remove(p)
        except Exception:
            pass


def child_log_handle():
    fn = os.path.join(LOG_DIR, "server-%s.log" % datetime.now().strftime("%Y%m%d"))
    return open(fn, "a", encoding="utf-8", errors="replace")


class Supervisor:
    def __init__(self):
        self.proc = None
        self.backoff = 1
        self.fails = 0
        self.swept_day = None
        self.reminded_day = None
        self.doubt_day = ""
        self.reported_day = None
        self.last_start = 0
        self.started_at = time.time()

    def start_child(self):
        logh = child_log_handle()
        cmd = [sys.executable, os.path.join(HERE, "server.py")]
        self.proc = subprocess.Popen(cmd, cwd=HERE, stdout=logh, stderr=subprocess.STDOUT,
                                     creationflags=CREATE_NO_WINDOW)
        self.last_start = time.time()
        log("已拉起 server.py (pid=%d)" % self.proc.pid)

    def stop_child(self, why=""):
        if not self.proc:
            return
        log("停止子进程 pid=%d %s" % (self.proc.pid, why))
        try:
            self.proc.terminate()
            self.proc.wait(timeout=8)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass
        self.proc = None

    def ensure_alive(self):
        """子进程死了就按退避重启；活着就查健康。"""
        if self.proc is None or self.proc.poll() is not None:
            code = None if self.proc is None else self.proc.returncode
            if self.proc is not None:
                log("子进程退出，code=%s，%d 秒后重启" % (code, self.backoff))
            time.sleep(self.backoff)
            self.backoff = min(30, self.backoff * 2)
            self.start_child()
            return
        # 健康检查
        try:
            h = http_get("/healthz", timeout=4)
            if h.get("ok"):
                self.fails = 0
                self.backoff = 1
                return
        except Exception as e:
            self.fails += 1
            log("健康检查失败 %d/3：%s" % (self.fails, type(e).__name__))
            if self.fails >= 3:
                log("连续失败，强制重启")
                self.stop_child("健康检查失败")
                self.fails = 0

    def daily_sweep(self):
        """每天 03:00 之后跑一次；启动时若超过 24 小时没跑也补一次。"""
        if time.time() - self.started_at < 120:      # 启动后两分钟内不抢跑
            return
        now = datetime.now()
        today = now.strftime("%Y-%m-%d")
        if self.swept_day == today:
            return
        try:
            st = http_get("/api/sweep", timeout=5)
            last = st.get("last") or 0
        except Exception:
            return
        due_by_clock = now.hour >= 3
        stale = (time.time() - last) > 86400
        if not (due_by_clock or stale):
            return
        if not st.get("candidates"):
            self.swept_day = today
            return
        try:
            log("开始内容复检：%d 篇待查" % len(st["candidates"]))
            r = http_post("/api/sweep", {"limit": 10}, timeout=1800)
            log("复检完成：查 %d 篇，修订 %d 篇，问题 %d 处"
                % (r.get("checked", 0), r.get("fixed", 0), r.get("issues", 0)))
        except Exception as e:
            log("复检失败：%s（稍后重试）" % type(e).__name__)
            return                                    # 失败不记当天，下一轮再试
        self.swept_day = today

    def weekly_organize(self):
        """每周日 04:00 之后跑一次概念整理；失败下一轮再试。"""
        now = datetime.now()
        if now.weekday() != 6 or now.hour < 4:
            return
        stamp = os.path.join(os.path.dirname(PID_FILE), "organize.last")
        try:
            last = float(open(stamp, encoding="utf-8").read().strip())
        except Exception:
            last = 0.0
        if time.time() - last < 6 * 86400:
            return
        try:
            here = os.path.dirname(os.path.abspath(__file__))
            cmd = [sys.executable, os.path.join(here, "organize.py")]
            subprocess.run(cmd, cwd=here, timeout=600, check=False,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            with open(stamp, "w", encoding="utf-8") as f:
                f.write(str(time.time()))
            log("概念整理完成")
        except Exception as e:
            log("概念整理失败：%s" % type(e).__name__)

    def daily_remind(self):
        """到点提醒今天该复习什么。时间与周几都由设置里的 plan 决定。"""
        try:
            st = http_get("/api/plan", timeout=5).get("plan") or {}
        except Exception:
            return
        if not st.get("remindOn", True):
            return
        now = datetime.now()
        try:
            hh, mm = [int(x) for x in str(st.get("remindAt") or "08:30").split(":")]
        except Exception:
            hh, mm = 8, 30
        days = str(st.get("remindDays") or "1,2,3,4,5,6,7")
        allowed = {x.strip() for x in days.split(",") if x.strip()}
        if str(now.isoweekday()) not in allowed:
            return
        if (now.hour, now.minute) < (hh, mm):
            return
        today = now.strftime("%Y-%m-%d")
        if self.reminded_day == today:
            return
        try:
            due = http_get("/api/due", timeout=5).get("due") or []
        except Exception:
            return
        self.reminded_day = today
        if not due:
            return
        titles = "、".join([(x.get("title") or x.get("question") or "")[:14] for x in due[:3]])
        try:
            import report as _rep
            _rep.notify("Vibe-Pi · 今天该复习", "%d 篇到期：%s" % (len(due), titles))
            log("已提醒复习 %d 篇" % len(due))
        except Exception as e:
            log("提醒失败：%s" % type(e).__name__)

    def weekly_report_job(self):
        """每周一 08:00 生成周报并弹通知。"""
        now = datetime.now()
        if now.weekday() != 0 or now.hour < 8:
            return
        today = now.strftime("%Y-%m-%d")
        if self.reported_day == today:
            return
        try:
            r = http_get("/api/report", timeout=120)
            md = r.get("markdown") or ""
            head = ""
            for line in md.splitlines():
                if line.startswith("- 新学"):
                    head = line.lstrip("- ")
                    break
            import report as _rep
            _rep.notify("Vibe-Pi · 本周周报", head or "周报已生成，在 reports/ 里")
            log("周报已生成")
        except Exception as e:
            log("周报失败：%s" % type(e).__name__)
            return
        self.reported_day = today

    def daily_doubts(self):
        """每天 03:40 之后自动核查未决疑点，最多 3 条。"""
        now = datetime.now()
        if now.hour < 3 or (now.hour == 3 and now.minute < 40):
            return
        today = now.strftime("%Y-%m-%d")
        if getattr(self, "doubt_day", "") == today:
            return
        try:
            r = http_post("/api/doubt/auto", {"limit": 3}, timeout=900)
            if r.get("checked"):
                log("疑点自动核查：%d 条，定下 %d，存疑 %d，改 %d 页"
                    % (r.get("checked"), r.get("resolved"), r.get("accepted"), r.get("fixed")))
                try:
                    import report as _rep
                    _rep.notify("Vibe-Pi · 疑点已核查",
                                "查了 %d 条，定下 %d，存疑 %d" % (r.get("checked"), r.get("resolved"), r.get("accepted")))
                except Exception:
                    pass
        except Exception as e:
            log("疑点核查失败：%s" % type(e).__name__)
            return
        self.doubt_day = today

    def run(self):
        log("Vibe-Pi daemon 启动，目标 %s" % BASE)
        rotate_logs()
        if port_open():
            log("端口 %d 已被占用，只打开浏览器" % PORT)
            open_browser()
            return 0
        self.start_child()
        open_browser()
        while True:
            time.sleep(20)
            rotate_logs()
            for step in (self.ensure_alive, self.daily_sweep, self.weekly_organize,
                         self.daily_remind, self.weekly_report_job):
                try:
                    step()
                except Exception as e:
                    log("任务 %s 出错：%s" % (getattr(step, "__name__", "?"), type(e).__name__))

    def shutdown(self, *_):
        log("收到退出信号")
        self.stop_child("主动退出")
        try:
            if os.path.exists(PID_FILE):
                os.remove(PID_FILE)
        except Exception:
            pass
        sys.exit(0)


def write_pid():
    try:
        with open(PID_FILE, "w", encoding="utf-8") as f:
            f.write(str(os.getpid()))
    except Exception:
        pass


def stop_running():
    """--stop：读 pid 文件结束守护进程，再按端口兜底。"""
    killed = []
    try:
        pid = int(open(PID_FILE, encoding="utf-8").read().strip())
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True)
        else:
            os.kill(pid, signal.SIGTERM)
        killed.append(pid)
    except Exception:
        pass
    for _ in range(10):
        if not port_open():
            break
        time.sleep(0.5)
    if port_open():
        # 端口还占着：找占用者强杀
        try:
            raw = subprocess.run(["netstat", "-ano"], capture_output=True,
                                 creationflags=CREATE_NO_WINDOW).stdout
            out = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
            for line in out.splitlines():
                if (":%d" % PORT) in line and "LISTENING" in line:
                    pid = line.split()[-1]
                    subprocess.run(["taskkill", "/PID", pid, "/F"], capture_output=True)
                    killed.append(pid)
        except Exception:
            pass
    print("已停止" if not port_open() else "停止失败，端口仍被占用")
    return 0 if not port_open() else 1


if __name__ == "__main__":
    if "--stop" in sys.argv:
        sys.exit(stop_running())
    write_pid()
    sup = Supervisor()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, sup.shutdown)
        except Exception:
            pass
    try:
        sys.exit(sup.run())
    finally:
        sup.stop_child("进程结束")
