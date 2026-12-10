#!/usr/bin/env python3
"""采集本机运行状态，写出聚合 JSON 供博客只读展示。

设计约束（写代码前先定死，别越界）：
  * 只输出数值、布尔、中文标签 —— 不含进程名、路径、内网 IP、用户名、
    主机名、城市的任何一项。字段名以外不泄露任何拓扑信息。
  * 仅用标准库，不装依赖。
  * 原子写入：先写 .tmp 再 os.replace，避免博客抓到半个 JSON。
  * 每一段都独立 try/except —— 单段失败退化成默认值，不能让整份文件写不出来。

输出：/var/www/status/status.json（Caddy 以 /status.json 只读暴露）

---- 部署（服务器上，ubuntu 用户）----
    sudo mkdir -p /opt/srv-status /var/www/status
    sudo install -m 755 -o ubuntu -g ubuntu srv-status-collect.py /opt/srv-status/collect.py
    sudo chown ubuntu:ubuntu /var/www/status

    crontab -e 加一行（每 5 分钟一轮，博客侧按 15 分钟判断是否停更）：
        */5 * * * * /usr/bin/python3 /opt/srv-status/collect.py >/dev/null 2>&1

    Caddyfile 的站点块内（必须在 SPA 回退之前，否则会被 index.html 抢走）：
        handle /status.json {
            root * /var/www/status
            header Cache-Control "public, max-age=60"
            header Access-Control-Allow-Origin "*"
            file_server
        }

    注意：UNITS 里的 systemd 单元名是硬编码的，改服务名要同步这里，
    否则那一行会一直显示「进程未运行」。user 实例依赖 loginctl enable-linger。
"""

import json
import os
import subprocess
import time
import urllib.request
from datetime import datetime, timedelta, timezone

OUT_PATH = "/var/www/status/status.json"
TZ = timezone(timedelta(hours=8))
VERSION = 2

# systemd 单元 → 展示用中文标签。第三项：是否属于 user 实例（--user）。
# 第四项：功能性探测（URL, 期望内容）—— 进程 active 不等于能干活，
# 两个条件都成立才算「正常」。URL 只出现在这份脚本里，不进输出。
UNITS = (
    (
        "站点后端",
        "site-backend.service",
        False,
        ("http://127.0.0.1:3000/api/health", ("json", {"status": "ok", "db": "ok"})),
    ),
    ("反向代理", "caddy.service", False, ("http://127.0.0.1:2019/config/", None)),
    ("自动化助手", "hermes-gateway.service", True, ("http://127.0.0.1:9119/", None)),
    (
        "浏览器环境",
        "hermes-browser.service",
        True,
        ("http://127.0.0.1:9222/json/version", ("text", "Browser")),
    ),
)

# 对外连通性探测（只探测公开域名，探测结果只保留布尔与毫秒）
CHECKS = (
    ("博客", "https://blog.hssos.com/"),
    ("主站", "https://zc.704878.xyz/"),
)


def read_text(path, default=""):
    try:
        with open(path, "rb") as f:
            return f.read().decode("utf-8", "replace")
    except OSError:
        return default


def uptime_block():
    raw = read_text("/proc/uptime", "0 0").split()
    sec = float(raw[0]) if raw else 0.0
    days = int(sec // 86400)
    hours = int((sec % 86400) // 3600)
    mins = int((sec % 3600) // 60)
    if days > 0:
        text = "%d 天 %d 小时" % (days, hours)
    elif hours > 0:
        text = "%d 小时 %d 分" % (hours, mins)
    else:
        text = "%d 分钟" % mins
    return {"seconds": int(sec), "days": days, "text": text}


def load_block():
    parts = read_text("/proc/loadavg", "0 0 0").split()
    try:
        one, five, fifteen = float(parts[0]), float(parts[1]), float(parts[2])
    except (IndexError, ValueError):
        one = five = fifteen = 0.0
    return {"load1": round(one, 2), "load5": round(five, 2), "load15": round(fifteen, 2)}


def cpu_block(sample=0.25):
    def snap():
        line = read_text("/proc/stat", "").splitlines()
        if not line:
            return 0, 0
        fields = [int(x) for x in line[0].split()[1:]]
        idle = fields[3] + (fields[4] if len(fields) > 4 else 0)  # idle + iowait
        return sum(fields), idle

    total1, idle1 = snap()
    time.sleep(sample)
    total2, idle2 = snap()
    dt, di = total2 - total1, idle2 - idle1
    percent = 0.0 if dt <= 0 else max(0.0, min(100.0, (dt - di) / dt * 100))
    return {"cores": os.cpu_count() or 1, "percent": round(percent, 1)}


def memory_block():
    info = {}
    for line in read_text("/proc/meminfo", "").splitlines():
        key, _, rest = line.partition(":")
        chunk = rest.split()
        if chunk:
            info[key.strip()] = int(chunk[0])  # kB
    total_mb = info.get("MemTotal", 0) // 1024
    avail_mb = info.get("MemAvailable", info.get("MemFree", 0)) // 1024
    used_mb = max(0, total_mb - avail_mb)
    percent = round(used_mb / total_mb * 100, 1) if total_mb else 0.0
    return {"total_mb": total_mb, "used_mb": used_mb, "percent": percent}


def disk_block(path="/"):
    st = os.statvfs(path)
    total = st.f_blocks * st.f_frsize
    free = st.f_bavail * st.f_frsize
    used = max(0, total - free)
    return {
        "total_gb": round(total / 2**30, 1),
        "used_gb": round(used / 2**30, 1),
        "percent": round(used / total * 100, 1) if total else 0.0,
    }


def unit_state(name, user_scope):
    """三态：True=active、False=确实没在跑、None=命令本身失败（判断不了）。

    区分 None 是为了避免假阳性：user 实例整套失效时 systemctl --user 会报错，
    那时服务可能好着呢，不能因此挂一片红。
    """
    cmd = ["systemctl"]
    env = dict(os.environ)
    if user_scope:
        cmd.append("--user")
        env["XDG_RUNTIME_DIR"] = "/run/user/%d" % os.getuid()
        env.pop("DBUS_SESSION_BUS_ADDRESS", None)
    cmd += ["is-active", name]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=6, env=env)
        out = (res.stdout or "").strip()
        if not out:
            return None
        return out == "active"
    except (OSError, subprocess.SubprocessError):
        return None


def probe_local(url, expect=None, timeout=4):
    """本地功能探测：连得上且内容符合预期才算健康。

    expect 支持 ("json", {字段: 值}) 与 ("text", 关键字)；None 只要求 2xx/3xx。
    失败重试一次 —— 一次瞬时抖动不该在页面上留 5 分钟的红点。
    """
    for attempt in (0, 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "srv-status/2"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if not 200 <= resp.status < 400:
                    raise ValueError("status %d" % resp.status)
                if not expect:
                    return True
                kind, want = expect
                body = resp.read(8192).decode("utf-8", "replace")
                if kind == "text":
                    if want in body:
                        return True
                elif all(
                    str(json.loads(body).get(k)) == v for k, v in want.items()
                ):
                    return True
        except Exception:  # noqa: BLE001 —— 探测失败就是 false
            pass
        if attempt == 0:
            time.sleep(0.4)
    return False


def services_block():
    items = []
    for label, unit, user_scope, probe in UNITS:
        process = unit_state(unit, user_scope)
        response = probe_local(*probe) if probe else True
        if not response:
            ok, reason = False, "无响应"
        elif process is False:
            ok, reason = False, "进程未运行"
        else:
            # 探测通过就说明服务在干活；process 为 None 只是读不到状态，不算异常
            ok, reason = True, ""
        items.append(
            {
                "label": label,
                "ok": ok,
                "process": process,
                "response": response,
                "reason": reason,
            }
        )
    return items


def probe(url, timeout=6):
    started = time.time()
    ok = False
    try:
        req = urllib.request.Request(
            url, method="GET", headers={"User-Agent": "srv-status/1"}
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            ok = 200 <= resp.status < 400
    except Exception:  # noqa: BLE001 —— 探测失败就是 false，不需要区分原因
        ok = False
    return {"label": "", "ok": ok, "ms": int((time.time() - started) * 1000)}


def checks_block():
    items = []
    for label, url in CHECKS:
        item = probe(url)
        item["label"] = label
        items.append(item)
    return items


def safe(fn, default):
    try:
        return fn()
    except Exception:  # noqa: BLE001
        return default


def main():
    now = datetime.now(TZ)
    payload = {
        "version": VERSION,
        "ok": True,
        "generated_at": now.isoformat(timespec="seconds"),
        "generated_at_text": now.strftime("%Y-%m-%d %H:%M"),
        "uptime": safe(uptime_block, {"seconds": 0, "days": 0, "text": "未知"}),
        "load": safe(load_block, {"load1": 0.0, "load5": 0.0, "load15": 0.0}),
        "cpu": safe(cpu_block, {"cores": 1, "percent": 0.0}),
        "memory": safe(memory_block, {"total_mb": 0, "used_mb": 0, "percent": 0.0}),
        "disk": safe(disk_block, {"total_gb": 0.0, "used_gb": 0.0, "percent": 0.0}),
        "services": safe(services_block, []),
        "checks": safe(checks_block, []),
    }

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    tmp = OUT_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, OUT_PATH)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
