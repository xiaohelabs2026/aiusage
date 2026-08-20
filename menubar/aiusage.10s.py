#!/usr/bin/env python3
# -*- coding: utf-8 -*-
#
# <xbar.title>AI 用量状态灯</xbar.title>
# <xbar.version>v1.0</xbar.version>
# <xbar.author>aiusage</xbar.author>
# <xbar.desc>菜单栏常驻显示 AI 工具的忙/闲状态灯与额度用量，阈值弹原生通知。只读本地监控台 /api/status，不改后端。</xbar.desc>
# <xbar.dependencies>python3</xbar.dependencies>
#
# 放在 SwiftBar 的插件目录里即可（文件名的 10s = 每 10 秒刷新一次）。
# 数据来源：本地监控台 http://localhost:3789/api/status（只读）。
# 忙/闲：看各工具的会话日志最近是否有写入，纯本地推断，不往后端加字段。

import json
import os
import subprocess
import tempfile
import time
import urllib.request

# 用 127.0.0.1（避免 localhost 走 IPv6 ::1 绕路），并绕过系统代理
API_URL = 'http://127.0.0.1:3789/api/status'
DASHBOARD_URL = 'http://127.0.0.1:3789'
BUSY_WINDOW_SECONDS = 45  # 日志在这段时间内有写入 = 工作中
WARN_PERCENT = 60         # 橙色
DANGER_PERCENT = 80       # 红色 + 通知
CRITICAL_PERCENT = 95     # 红色 + 紧急通知

# 各工具的会话日志位置（用于忙/闲判断），每项是 (目录, 文件名通配)。
# 通配符按工具区分：Gemini 两种客户端的落盘格式和位置都不一样，
# 写死成 *.jsonl 的话它永远检测不到，菜单栏就会一直说它是闲的。
HOME = os.path.expanduser('~')
LOG_DIRS = {
    'claude': [(os.path.join(HOME, '.claude', 'projects'), '*.jsonl')],
    'codex': [(os.path.join(HOME, '.codex', 'sessions'), '*.jsonl')],
    'gemini': [
        (os.path.join(HOME, '.gemini', 'antigravity-ide', 'conversations'), '*.db'),
        (os.path.join(HOME, '.gemini', 'tmp'), '*.json'),
    ],
}

STATE_DIR = os.path.join(HOME, 'Library', 'Application Support', 'aiusage-menubar')
STATE_FILE = os.path.join(STATE_DIR, 'notify-state.json')

TOOL_LABELS = {'claude': 'Claude Code', 'codex': 'Codex', 'gemini': 'Gemini'}
WINDOW_LABELS = {'5h': '5 小时', '7d': '周限额'}


# 明确不走任何代理的 opener：不少代理软件会把发往本机的请求也塞进代理，导致超时
_NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def fetch_status():
    """拉取监控台状态；失败返回 None。绕过系统代理，5 秒超时。"""
    try:
        with _NO_PROXY_OPENER.open(API_URL, timeout=5) as resp:
            return json.load(resp)
    except Exception:
        return None


def tool_busy(now, marker_path):
    """返回 {tool: bool}，判断各工具日志是否在 BUSY_WINDOW_SECONDS 内被写过。"""
    result = {}
    for tool, targets in LOG_DIRS.items():
        busy = False
        for d, pattern in targets:
            if not os.path.isdir(d):
                continue
            try:
                out = subprocess.run(
                    ['find', d, '-name', pattern, '-newer', marker_path, '-print', '-quit'],
                    capture_output=True, text=True, timeout=3,
                )
                if out.stdout.strip():
                    busy = True
                    break
            except Exception:
                pass
        result[tool] = busy
    return result


def make_marker(now):
    """建一个 mtime = now - BUSY_WINDOW 的临时文件，供 find -newer 用。"""
    fd, path = tempfile.mkstemp(prefix='aiusage-marker-')
    os.close(fd)
    cutoff = now - BUSY_WINDOW_SECONDS
    os.utime(path, (cutoff, cutoff))
    return path


def color_for(pct):
    if pct >= DANGER_PERCENT:
        return '#e5484d'
    if pct >= WARN_PERCENT:
        return '#d97706'
    return None


def reset_text(resets_at, now):
    if not resets_at:
        return ''
    d = int(resets_at) - now
    if d <= 0:
        return '即将刷新'
    if d < 3600:
        return f'{d // 60} 分后刷新'
    if d < 86400:
        return f'{d // 3600}h{(d % 3600) // 60}m 后刷新'
    return f'{d // 86400} 天后刷新'


def load_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(state):
    try:
        os.makedirs(STATE_DIR, exist_ok=True)
        with open(STATE_FILE, 'w') as f:
            json.dump(state, f)
    except Exception:
        pass


def notify(title, message):
    """发原生通知；用 osascript，稳妥。"""
    try:
        text = message.replace('"', '\\"')
        ttl = title.replace('"', '\\"')
        subprocess.run(
            ['osascript', '-e', f'display notification "{text}" with title "{ttl}" sound name "Ping"'],
            capture_output=True, timeout=3,
        )
    except Exception:
        pass


def check_thresholds(statuses, now):
    """跨过 80%/95% 阈值时发一次通知（用状态文件避免重复）。"""
    state = load_state()
    new_state = {}
    for s in statuses:
        for w in s.get('windows', []):
            key = f"{s['tool']}:{w['kind']}"
            pct = w['usedPercent']
            prev = state.get(key)
            new_state[key] = pct
            label = f"{TOOL_LABELS.get(s['tool'], s['tool'])} · {WINDOW_LABELS.get(w['kind'], w['kind'])}"
            if pct >= CRITICAL_PERCENT and (prev is None or prev < CRITICAL_PERCENT):
                notify('额度即将耗尽 ⚠️', f'{label} 已用 {pct:.0f}%，{reset_text(w.get("resetsAt"), now)}')
            elif pct >= DANGER_PERCENT and (prev is None or prev < DANGER_PERCENT):
                notify('额度告急', f'{label} 已用 {pct:.0f}%，{reset_text(w.get("resetsAt"), now)}')
    save_state(new_state)


def render_offline():
    print('⚪︎ 离线 | color=#888')
    print('---')
    print('监控台未运行 | color=#888')
    print('启动后自动恢复（localhost:3789）| color=#888')
    print(f'打开监控台 | href={DASHBOARD_URL}')
    print('手动刷新 | refresh=true')


def render(data, busy, now):
    statuses = data.get('statuses', [])
    connected = [s for s in statuses if s.get('connected') and s.get('windows')]
    any_busy = any(busy.get(s['tool']) for s in connected)

    # 菜单栏标题：状态灯 + 最紧张的一个百分比
    light = '🟢' if any_busy else '⚪️'
    top = max((w['usedPercent'] for s in connected for w in s['windows']), default=None)
    title = f'{light} {top:.0f}%' if top is not None else light
    title_color = color_for(top) if top is not None else None
    print(f'{title}{f" | color={title_color}" if title_color else ""}')

    # 下拉详情
    print('---')
    print(f'AI 用量监控 | href={DASHBOARD_URL}')
    print('---')
    for s in statuses:
        tool = s['tool']
        name = TOOL_LABELS.get(tool, tool)
        if not s.get('connected') or not s.get('windows'):
            # 连得上但没有额度窗口，说明这个工具本身就不提供额度数据
            # （Antigravity 就是这样）。一律写「停」等于在报假状态：
            # 人正用着它，菜单栏却说它停了。
            in_use = s.get('connected')
            state = '在用' if in_use else '停'
            reason = s.get('note') or s.get('error') or '未连接'
            print(f'{name}  {state} | color=#888')
            print(f'-- {reason} | color=#888')
            continue
        is_busy = busy.get(tool)
        stale = ' · 限流中' if s.get('stale') else ''
        light_txt = '🟢 工作中' if is_busy else '⚪️ 空闲'
        print(f'{name}  {light_txt}{stale} | color={"#16a34a" if is_busy else "#888"}')
        for w in s['windows']:
            wl = WINDOW_LABELS.get(w['kind'], w['kind'])
            pct = w['usedPercent']
            rt = reset_text(w.get('resetsAt'), now)
            c = color_for(pct)
            line = f'-- {wl}  {pct:.0f}%   {rt}'
            print(f'{line}{f" | color={c}" if c else ""}')
    print('---')
    print(f'打开监控台 | href={DASHBOARD_URL}')
    print('手动刷新 | refresh=true')


def main():
    now = int(time.time())
    data = fetch_status()
    if data is None:
        render_offline()
        return
    marker = make_marker(now)
    try:
        busy = tool_busy(now, marker)
    finally:
        try:
            os.remove(marker)
        except OSError:
            pass
    render(data, busy, now)
    check_thresholds(data.get('statuses', []), now)


if __name__ == '__main__':
    main()
