import json
import os
import re
import sys
import threading
import time
import uuid
from datetime import date, datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
DATA_FILE = DATA_DIR / "data.json"
SUMMARY_DIR = DATA_DIR / "summaries"
AI_HOT_DIR = DATA_DIR / "ai-hot"
DEFAULT_VAULT_DIR = ROOT / "obsidian-vault"
AGENT_DIR = ROOT / ".workbuddy" / "agent"
AGENT_INBOX = AGENT_DIR / "inbox"
AGENT_OUTBOX = AGENT_DIR / "outbox"
DATA_DIR.mkdir(parents=True, exist_ok=True)
SUMMARY_DIR.mkdir(parents=True, exist_ok=True)
AI_HOT_DIR.mkdir(parents=True, exist_ok=True)
AGENT_INBOX.mkdir(parents=True, exist_ok=True)
AGENT_OUTBOX.mkdir(parents=True, exist_ok=True)

MONTH_RE = re.compile(r"^\d{4}-\d{2}\.md$")


def default_data():
    return {
        "version": 1,
        "tasks": [],
        "notes": [],
        "expenses": [],
        "habits": [],
        "habitLogs": [],
        "projects": [],
        "resources": [],
        "links": [],
        "settings": {
            "theme": "light",
            "dataDir": str(DATA_DIR),
            "vaultDir": str(DEFAULT_VAULT_DIR),
            "vaultName": "obsidian-vault",
            "visibleModules": ["overview", "calendar", "tasks", "notes", "expenses", "habits", "projects", "resources", "links", "settings"],
            "searchScope": ["tasks", "notes", "expenses"],
            "a11y": {"keyboard": True, "highContrast": False},
        },
    }


def load_data():
    if not DATA_FILE.exists():
        data = default_data()
        save_data(data)
        return data
    try:
        data = json.loads(DATA_FILE.read_text(encoding="utf-8"))
        defaults = default_data()
        for key in ("tasks", "notes", "expenses", "habits", "habitLogs", "projects", "resources", "links"):
            if not isinstance(data.get(key), list):
                data[key] = []
        settings = data.get("settings")
        if not isinstance(settings, dict):
            settings = {}
        for key, value in defaults["settings"].items():
            settings.setdefault(key, value)
        visible = settings.get("visibleModules")
        if not isinstance(visible, list):
            visible = defaults["settings"]["visibleModules"]
        else:
            visible = [m for m in defaults["settings"]["visibleModules"] if m in ("habits", "projects", "resources", "links") or m in visible]
        settings["visibleModules"] = visible
        data["settings"] = settings
        return data
    except Exception:
        # 数据损坏：备份原文件再回退默认值，避免静默丢失
        try:
            import shutil, datetime
            backup = DATA_FILE.with_name(DATA_FILE.stem + ".corrupt-" + datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + ".json")
            shutil.copy2(DATA_FILE, backup)
            print("WARN: data.json 损坏，已备份到", backup)
        except Exception:
            pass
        return default_data()


def save_data(data):
    # 防呆：拒绝把非状态载荷（如 {"data": {...}} 包裹层）写成根对象导致清库。
    if isinstance(data, dict) and "tasks" not in data and isinstance(data.get("data"), dict):
        data = data["data"]
    if not isinstance(data, dict) or "tasks" not in data:
        raise ValueError("invalid state payload: missing 'tasks' key")
    # 原子写入：先写临时文件再替换，防止写入中途崩溃导致数据损坏
    tmp = DATA_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(DATA_FILE)


# ===== 每日总结（22:00 自动生成） =====
# 数据范围：任务与日程、速记笔记、记账支出。
# 结构：分类分组 + 时间线一览（混合结构）。
# 输出：Obsidian Markdown（工作台/总结/YYYY-MM-DD.md）+ 结构化记录（data/summaries/YYYY-MM-DD.json）+ 总览页卡片。
# 失败处理：自动重试 1 次；仍失败则降级保存原始数据快照（snapshot-*.json），不影响正常数据保存。


def write_json_atomic(path, obj):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _d(v):
    return str(v or "")[:10]


def _hm(v):
    s = str(v or "")
    return s[11:16] if len(s) >= 16 else ""


def _parse_dt(v):
    """解析时间字段；createdAt 为 UTC ISO（带 Z），换算到本地时区后再取日期/时刻。"""
    s = str(v or "").strip()
    if not s:
        return None
    try:
        s2 = s[:-1] + "+00:00" if s.endswith("Z") else s
        dt = datetime.fromisoformat(s2)
    except Exception:
        try:
            dt = datetime.fromisoformat(s.replace(" ", "T"))
        except Exception:
            return None
    return dt.astimezone() if dt.tzinfo is not None else dt


def _d(v):
    dt = _parse_dt(v)
    return dt.strftime("%Y-%m-%d") if dt else str(v or "")[:10]


def _hm(v):
    dt = _parse_dt(v)
    return dt.strftime("%H:%M") if dt else ""


def collect_activities(data, date_str):
    """收集指定日期的活动：任务与日程、速记、记账。只读，不修改 data。"""
    tasks = [t for t in (data.get("tasks") or []) if not t.get("deletedAt")]
    notes = [n for n in (data.get("notes") or []) if not n.get("deletedAt")]
    expenses = [e for e in (data.get("expenses") or []) if not e.get("deletedAt")]

    def prio(t):
        return {"high": "高", "mid": "中", "low": "低"}.get(t.get("priority") or "mid", "中")

    def task_line(t):
        span = _hm(t.get("startAt")) + ("–" + _hm(t.get("endAt")) if t.get("endAt") else "")
        head = (span + " " if span else "") + str(t.get("title") or "（无标题）")
        extra = []
        if t.get("priority") in ("high", "low"):
            extra.append("优先级：" + prio(t))
        if t.get("description"):
            desc = str(t.get("description")).split("\n")[0]
            extra.append(desc[:40])
        return head + (("（" + "；".join(extra) + "）") if extra else "")

    new_tasks = [t for t in tasks if _d(t.get("createdAt")) == date_str]
    done_tasks = [t for t in tasks if t.get("status") == "done" and _d(t.get("updatedAt")) == date_str]
    changed_tasks = [t for t in tasks
                     if _d(t.get("updatedAt")) == date_str
                     and _d(t.get("createdAt")) != date_str
                     and t.get("status") != "done"]
    scheduled = [t for t in tasks if _d(t.get("startAt")) == date_str]
    scheduled.sort(key=lambda t: str(t.get("startAt") or ""))

    day_notes = [n for n in notes if _d(n.get("createdAt")) == date_str]
    day_notes.sort(key=lambda n: str(n.get("createdAt") or ""))
    day_exp = [e for e in expenses if _d(e.get("date")) == date_str or _d(e.get("createdAt")) == date_str]
    day_exp.sort(key=lambda e: (_hm(e.get("createdAt")) or _hm(e.get("date")) or ""))

    exp_total = sum(float(e.get("amount") or 0) for e in day_exp)
    month = date_str[:7]
    month_total = sum(float(e.get("amount") or 0) for e in expenses if _d(e.get("date"))[:7] == month)
    cat_totals = {}
    for e in day_exp:
        c = str(e.get("category") or "其他")
        cat_totals[c] = cat_totals.get(c, 0) + float(e.get("amount") or 0)

    # 时间线：按时刻合并三类事件
    timeline = []
    for t in scheduled:
        timeline.append({"time": _hm(t.get("startAt")) or "00:00", "kind": "日程", "text": str(t.get("title") or "")})
    for t in new_tasks:
        timeline.append({"time": _hm(t.get("createdAt")) or "00:00", "kind": "新增", "text": str(t.get("title") or "")})
    for t in done_tasks:
        timeline.append({"time": _hm(t.get("updatedAt")) or "00:00", "kind": "完成", "text": str(t.get("title") or "")})
    for n in day_notes:
        timeline.append({"time": _hm(n.get("createdAt")) or "00:00", "kind": "速记",
                         "text": str(n.get("content") or "")[:40]})
    for e in day_exp:
        timeline.append({"time": _hm(e.get("createdAt")) or "12:00", "kind": "记账",
                         "text": str(e.get("category") or "") + " ¥" + format(float(e.get("amount") or 0), ".2f") +
                                 ((" " + str(e.get("note"))) if e.get("note") else "")})
    timeline.sort(key=lambda x: x["time"])

    return {
        "tasksNew": [task_line(t) for t in new_tasks],
        "tasksDone": [task_line(t) for t in done_tasks],
        "tasksChanged": [task_line(t) for t in changed_tasks],
        "scheduled": [task_line(t) for t in scheduled],
        "notes": [{"time": _hm(n.get("createdAt")), "content": str(n.get("content") or ""),
                   "tags": n.get("tags") or []} for n in day_notes],
        "expenses": [{"time": _hm(e.get("createdAt")) or _d(e.get("date")), "category": str(e.get("category") or "其他"),
                      "amount": float(e.get("amount") or 0), "note": str(e.get("note") or "")} for e in day_exp],
        "counts": {
            "tasksNew": len(new_tasks), "tasksDone": len(done_tasks), "tasksChanged": len(changed_tasks),
            "scheduled": len(scheduled), "notes": len(day_notes), "expenses": len(day_exp),
            "expenseToday": round(exp_total, 2), "expenseMonth": round(month_total, 2)
        },
        "catTotals": {k: round(v, 2) for k, v in sorted(cat_totals.items(), key=lambda kv: -kv[1])},
        "timeline": timeline
    }


def render_summary_markdown(date_str, act, generated_at):
    c = act["counts"]
    lines = ["# " + date_str + " 每日总结", "",
             "> 由工作台自动生成于 " + generated_at, "",
             "## 概览",
             "- 任务与日程：新增 " + str(c["tasksNew"]) + " · 完成 " + str(c["tasksDone"]) +
             " · 变动 " + str(c["tasksChanged"]) + " · 今日日程 " + str(c["scheduled"]),
             "- 速记：" + str(c["notes"]) + " 条",
             "- 支出：今日 ¥" + format(c["expenseToday"], ".2f") + " · 本月 ¥" + format(c["expenseMonth"], ".2f"),
             ""]
    lines += ["## 任务与日程", ""]
    if act["scheduled"]:
        lines += ["### 今日日程"] + ["- " + x for x in act["scheduled"]] + [""]
    if act["tasksNew"]:
        lines += ["### 新增任务"] + ["- " + x for x in act["tasksNew"]] + [""]
    if act["tasksDone"]:
        lines += ["### 已完成"] + ["- " + x for x in act["tasksDone"]] + [""]
    if act["tasksChanged"]:
        lines += ["### 有变动"] + ["- " + x for x in act["tasksChanged"]] + [""]
    if not (act["scheduled"] or act["tasksNew"] or act["tasksDone"] or act["tasksChanged"]):
        lines += ["- 今日无任务变动", ""]
    lines += ["## 速记笔记", ""]
    if act["notes"]:
        for n in act["notes"]:
            tags = (" " + " ".join("#" + str(t) for t in n["tags"])) if n["tags"] else ""
            lines.append("- " + (n["time"] + " " if n["time"] else "") + n["content"].replace("\n", " ") + tags)
        lines.append("")
    else:
        lines += ["- 今日无速记", ""]
    lines += ["## 记账支出", ""]
    if act["expenses"]:
        lines += ["| 时间 | 分类 | 金额 | 备注 |", "| --- | --- | --- | --- |"]
        for e in act["expenses"]:
            lines.append("| " + e["time"] + " | " + e["category"] + " | ¥" + format(e["amount"], ".2f") +
                         " | " + e["note"].replace("|", "\\|").replace("\n", " ") + " |")
        lines.append("")
        if act["catTotals"]:
            lines.append("- 分类小计：" + "；".join(
                k + " ¥" + format(v, ".2f") for k, v in act["catTotals"].items()))
        lines += ["- 今日合计：¥" + format(c["expenseToday"], ".2f") +
                  " · 本月合计：¥" + format(c["expenseMonth"], ".2f"), ""]
    else:
        lines += ["- 今日无支出", ""]
    lines += ["## 时间线一览", ""]
    if act["timeline"]:
        lines += ["- " + x["time"] + " [" + x["kind"] + "] " + x["text"].replace("\n", " ")
                  for x in act["timeline"]]
    else:
        lines.append("- 今日暂无活动记录")
    lines.append("")
    return "\n".join(lines)


def summary_record_exists(date_str):
    return (SUMMARY_DIR / (date_str + ".json")).exists()


def load_summary_record(date_str):
    p = SUMMARY_DIR / (date_str + ".json")
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


def run_daily_summary(date_str=None):
    """生成指定日期总结。失败重试 1 次；仍失败则降级保存数据快照并抛出异常。"""
    date_str = date_str or date.today().isoformat()
    last_err = None
    for attempt in (1, 2):
        try:
            data = load_data()
            act = collect_activities(data, date_str)
            generated_at = datetime.now().strftime("%Y-%m-%d %H:%M")
            markdown = render_summary_markdown(date_str, act, generated_at)
            record = {"date": date_str, "generatedAt": generated_at, "markdown": markdown, **act}
            write_json_atomic(SUMMARY_DIR / (date_str + ".json"), record)
            # 写入 Obsidian（vault 写失败不吞掉 JSON 记录，标记后仍算成功）
            md_err = None
            try:
                out_dir = vault_dir() / "工作台" / "总结"
                out_dir.mkdir(parents=True, exist_ok=True)
                (out_dir / (date_str + ".md")).write_text(markdown, encoding="utf-8")
            except Exception as e:
                md_err = str(e)
                record["mdError"] = md_err
                write_json_atomic(SUMMARY_DIR / (date_str + ".json"), record)
            append_summary_log({"date": date_str, "status": "ok", "at": datetime.now().isoformat(),
                                "mdError": md_err})
            return record
        except Exception as e:
            last_err = e
    # 降级落盘：保存原始数据快照，供后续补生成；绝不影响 data.json
    try:
        data = load_data()
        snap = {
            "date": date_str,
            "error": str(last_err),
            "at": datetime.now().isoformat(),
            "tasks": [t for t in (data.get("tasks") or []) if not t.get("deletedAt")],
            "notes": [n for n in (data.get("notes") or []) if not n.get("deletedAt")],
            "expenses": [e for e in (data.get("expenses") or []) if not e.get("deletedAt")],
        }
        write_json_atomic(SUMMARY_DIR / ("snapshot-" + date_str + ".json"), snap)
    except Exception:
        pass
    append_summary_log({"date": date_str, "status": "failed", "error": str(last_err),
                        "at": datetime.now().isoformat()})
    raise RuntimeError("每日总结生成失败：" + str(last_err))


def append_summary_log(entry):
    try:
        log_file = SUMMARY_DIR / "log.json"
        items = []
        if log_file.exists():
            try:
                items = json.loads(log_file.read_text(encoding="utf-8"))
            except Exception:
                items = []
        items.append(entry)
        items = items[-200:]
        write_json_atomic(log_file, items)
    except Exception:
        pass


# ===== AI 热榜（每日 08:00 检索前一日十大热门） =====
# 记录由定时自动化写入 data/ai-hot/YYYY-MM-DD.json；
# 文档镜像写入 obsidian-vault/工作台/AI热榜/YYYY-MM-DD.md。


def ai_hot_dates():
    dates = []
    for f in AI_HOT_DIR.glob("????-??-??.json"):
        dates.append(f.stem)
    dates.sort(reverse=True)
    return dates


def load_ai_hot(day):
    p = AI_HOT_DIR / (day + ".json")
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


def ai_hot_payload(day=None):
    dates = ai_hot_dates()
    if not day:
        day = dates[0] if dates else ""
    record = load_ai_hot(day) if day else None
    return {"date": day, "dates": dates, "record": record}


def summary_scheduler():
    """22:00 自动生成；服务在 22:00 后启动则补生成当日总结。幂等。"""
    while True:
        try:
            now = datetime.now()
            if now.hour >= 22:
                today = now.strftime("%Y-%m-%d")
                if not summary_record_exists(today):
                    run_daily_summary(today)
        except Exception:
            pass
        time.sleep(120)


def vault_dir():
    data = load_data()
    settings = data.get("settings") if isinstance(data, dict) else {}
    raw = (settings or {}).get("vaultDir") or str(DEFAULT_VAULT_DIR)
    p = Path(raw)
    if not p.is_absolute():
        p = ROOT / p
    p = p.resolve()
    root = ROOT.resolve()
    if p != root and root not in p.parents:
        p = DEFAULT_VAULT_DIR.resolve()
    p.mkdir(parents=True, exist_ok=True)
    return p


def mirror_dirs():
    base = vault_dir() / "工作台"
    notes = base / "速记"
    expenses = base / "记账"
    notes.mkdir(parents=True, exist_ok=True)
    expenses.mkdir(parents=True, exist_ok=True)
    return notes, expenses


def month_of(item, kind):
    if not isinstance(item, dict):
        return ""
    value = item.get("createdAt") if kind == "notes" else item.get("date")
    value = str(value or "")
    if len(value) < 7:
        return ""
    month = value[:7]
    return month if re.fullmatch(r"\d{4}-\d{2}", month) else ""


def md_escape(value):
    return str(value or "").replace("|", "\\|").replace("\r", " ").replace("\n", " ")


def note_line(item):
    time = str(item.get("createdAt") or "")[11:16]
    content = str(item.get("content") or "").replace("\r", " ").replace("\n", " ")
    tags = item.get("tags") or []
    suffix = " " + " ".join("#" + str(t) for t in tags) if tags else ""
    return "- " + time + " " + content + suffix


def expense_line(item):
    return "| " + md_escape(item.get("date")) + " | " + md_escape(item.get("category")) + \
        " | " + format(float(item.get("amount") or 0), ".2f") + " | " + \
        md_escape(item.get("note")) + " |"


def note_header(month):
    return "# " + month + " 速记\n\n"


def expense_header(month):
    return "# " + month + " 记账\n\n| 日期 | 分类 | 金额 | 备注 |\n|---|---|---|---|\n"


def append_mirror(kind, item):
    month = month_of(item, kind)
    if not month:
        raise ValueError("缺少有效日期，无法写入 Markdown 镜像")
    notes_dir, expenses_dir = mirror_dirs()
    if kind == "notes":
        target = notes_dir / (month + ".md")
        header = note_header(month)
        line = note_line(item)
    elif kind == "expenses":
        target = expenses_dir / (month + ".md")
        header = expense_header(month)
        line = expense_line(item)
    else:
        raise ValueError("未知的镜像类型：" + str(kind))
    need_header = not target.exists() or target.stat().st_size == 0
    with target.open("a", encoding="utf-8") as f:
        if need_header:
            f.write(header)
        f.write(line + "\n")


def write_month_file(target, header, rows):
    target.write_text(header + "\n".join(rows) + ("\n" if rows else ""), encoding="utf-8")


def clean_stale_files(folder, keep):
    for path in folder.glob("*.md"):
        if MONTH_RE.fullmatch(path.name) and path.name not in keep:
            path.unlink()


def rebuild_mirror(data):
    notes_dir, expenses_dir = mirror_dirs()
    notes = [x for x in (data.get("notes") or []) if isinstance(x, dict) and not x.get("deletedAt")]
    expenses = [x for x in (data.get("expenses") or []) if isinstance(x, dict) and not x.get("deletedAt")]

    note_groups = {}
    for item in notes:
        month = month_of(item, "notes")
        if month:
            note_groups.setdefault(month, []).append(item)
    expense_groups = {}
    for item in expenses:
        month = month_of(item, "expenses")
        if month:
            expense_groups.setdefault(month, []).append(item)

    clean_stale_files(notes_dir, {m + ".md" for m in note_groups})
    clean_stale_files(expenses_dir, {m + ".md" for m in expense_groups})

    for month, items in note_groups.items():
        items.sort(key=lambda x: str(x.get("createdAt") or ""))
        write_month_file(notes_dir / (month + ".md"), note_header(month), [note_line(x) for x in items])
    for month, items in expense_groups.items():
        items.sort(key=lambda x: str(x.get("date") or ""))
        write_month_file(expenses_dir / (month + ".md"), expense_header(month), [expense_line(x) for x in items])

    return {"notes": len(note_groups), "expenses": len(expense_groups)}


def mirror_status():
    notes_dir, expenses_dir = mirror_dirs()
    return {
        "vaultDir": str(vault_dir()),
        "notes": len([p for p in notes_dir.glob("*.md") if MONTH_RE.fullmatch(p.name)]),
        "expenses": len([p for p in expenses_dir.glob("*.md") if MONTH_RE.fullmatch(p.name)]),
    }


# 访问口令：为空表示不校验（仅本机 127.0.0.1 听命时安全）；--lan 时建议设置
ACCESS_TOKEN = os.environ.get("WORKBENCH_TOKEN", "").strip()
# 访问日志（排查局域网/手机连通性时用）：设置 WB_LOG=1 写入 .workbuddy/access.log
ACCESS_LOG = (ROOT / ".workbuddy" / "access.log") if os.environ.get("WB_LOG") else None


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_error(self, fmt, *args):
        self.log_message("ERR " + fmt, *args)

    def log_message(self, fmt, *args):
        if not ACCESS_LOG:
            return
        try:
            with open(ACCESS_LOG, "a", encoding="utf-8") as f:
                f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} "
                        f"{self.client_address[0]} {fmt % args}\n")
        except Exception:
            pass

    # ---- 手机/局域网访问控制 ----
    def _authed(self):
        """返回 (是否放行, 是否来自 URL 口令)。"""
        if not ACCESS_TOKEN:
            return True, False
        # 本机访问不校验（桌面快捷方式/自动化照旧）；仅当 Host 也指向本机时才豁免，
        # 这样经隧道/反向代理转发进来的外部请求（Host 为公网域名）仍需口令。
        host_hdr = (self.headers.get("Host") or "").split(":")[0].strip().lower()
        if (not os.environ.get("WB_FORCE_TOKEN")
                and self.client_address[0] in ("127.0.0.1", "::1")
                and host_hdr in ("127.0.0.1", "localhost", "::1", "")):
            return True, False
        q = parse_qs(urlsplit(self.path).query)
        if (q.get("t") or [""])[0] == ACCESS_TOKEN:
            return True, True
        if self.headers.get("X-Workbench-Token") == ACCESS_TOKEN:
            return True, False
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == "wb_token" and v == ACCESS_TOKEN:
                return True, False
        return False, False

    def _grant_cookie(self):
        """URL 带对口令 → 下发 Cookie 并跳回干净地址。"""
        q = parse_qs(urlsplit(self.path).query)
        q.pop("t", None)
        target = urlsplit(self.path).path
        if q:
            target += "?" + urlencode({k: v[0] for k, v in q.items()})
        self.send_response(302)
        self.send_header("Location", target or "/")
        self.send_header("Set-Cookie",
                         f"wb_token={ACCESS_TOKEN}; Path=/; Max-Age=2592000; SameSite=Lax; HttpOnly")
        self.end_headers()

    def _deny(self):
        body = (
            "<!doctype html><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<title>需要访问口令</title>"
            "<style>body{font-family:system-ui;background:#1b1a26;color:#eee;"
            "display:grid;place-items:center;height:100vh;margin:0}"
            "input{font-size:16px;padding:10px 12px;border-radius:8px;border:1px solid #555;"
            "background:#262435;color:#fff;width:60vw;max-width:260px}"
            "button{margin-left:8px;padding:10px 16px;border-radius:8px;border:0;background:#7c6cf5;color:#fff;font-size:15px}</style>"
            "<form method='get'><input name='t' placeholder='输入访问口令' autofocus>"
            "<button>进入</button></form>"
        ).encode("utf-8")
        self.send_response(401)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", 0))
        raw = self.rfile.read(length).decode("utf-8")
        return json.loads(raw) if raw else {}

    def obsidian_status(self):
        """检查工作台 vault 是否已在 Obsidian 中注册。"""
        target = str(vault_dir()).replace("\\", "/").rstrip("/").lower()
        registry = Path(os.environ.get("APPDATA", "")) / "obsidian" / "obsidian.json"
        registered, name, vaults = False, None, []
        try:
            raw = json.loads(registry.read_text(encoding="utf-8"))
            for vid, info in (raw.get("vaults") or {}).items():
                p = str(info.get("path") or "")
                vaults.append({"id": vid, "path": p})
                if p.replace("\\", "/").rstrip("/").lower() == target:
                    registered, name = True, Path(p).name
        except Exception:
            pass
        return {
            "registered": registered,
            "vaultName": name,
            "path": str(vault_dir()),
            "vaults": vaults,
        }

    def agent_inbox(self):
        items = []
        for f in sorted(AGENT_INBOX.glob("*.json")):
            try:
                items.append(json.loads(f.read_text(encoding="utf-8")))
            except Exception:
                continue
        return items

    def agent_outbox(self, task_id):
        if not re.fullmatch(r"[a-f0-9]{12}", task_id or ""):
            return {"status": "invalid"}
        out = AGENT_OUTBOX / (task_id + ".json")
        if out.exists():
            try:
                return json.loads(out.read_text(encoding="utf-8"))
            except Exception:
                return {"status": "invalid"}
        inbox = AGENT_INBOX / (task_id + ".json")
        if inbox.exists():
            return {"status": "pending"}
        return {"status": "not_found"}

    def do_GET(self):
        ok, via_query = self._authed()
        if not ok:
            self._deny()
            return
        if via_query:
            self._grant_cookie()
            return
        path = urlsplit(self.path).path
        parts = urlsplit(self.path)
        if path == "/api/agent/inbox":
            self._json({"ok": True, "items": self.agent_inbox()})
            return
        if path == "/api/agent/outbox":
            from urllib.parse import parse_qs
            q = parse_qs(parts.query)
            self._json({"ok": True, **self.agent_outbox((q.get("id") or [""])[0])})
            return
        if path == "/api/obsidian/status":
            self._json({"ok": True, **self.obsidian_status()})
            return
        if path == "/api/state":
            self._json({"mode": "server", "data": load_data()})
            return
        if path == "/api/mirror/status":
            self._json({"ok": True, "status": mirror_status()})
            return
        if path == "/api/summary/today":
            today = date.today().isoformat()
            self._json({"ok": True, "date": today, "record": load_summary_record(today)})
            return
        if path == "/api/ai-hot":
            from urllib.parse import parse_qs
            q = parse_qs(urlsplit(self.path).query)
            day = (q.get("date") or [""])[0]
            self._json({"ok": True, **ai_hot_payload(day)})
            return
        super().do_GET()

    def do_POST(self):
        ok, _ = self._authed()
        if not ok:
            self._deny()
            return
        path = urlsplit(self.path).path
        if path == "/api/agent/inbox":
            try:
                payload = self._read_json()
                command = str(payload.get("command") or "").strip()
                if not command or len(command) > 2000:
                    raise ValueError("指令不能为空且不能超过 2000 字")
                task_id = uuid.uuid4().hex[:12]
                item = {
                    "id": task_id,
                    "command": command,
                    "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime()),
                    "status": "pending"
                }
                (AGENT_INBOX / (task_id + ".json")).write_text(
                    json.dumps(item, ensure_ascii=False, indent=2), encoding="utf-8")
                self._json({"ok": True, "id": task_id})
            except Exception as e:
                self._json({"ok": False, "error": str(e)}, 400)
            return
        if path == "/api/agent/outbox":
            try:
                payload = self._read_json()
                task_id = str(payload.get("id") or "")
                status = str(payload.get("status") or "")
                if not re.fullmatch(r"[a-f0-9]{12}", task_id) or status not in ("done", "failed"):
                    raise ValueError("无效的回写参数")
                result = {
                    "id": task_id,
                    "status": status,
                    "result": str(payload.get("result") or ""),
                    "error": str(payload.get("error") or ""),
                    "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime())
                }
                (AGENT_OUTBOX / (task_id + ".json")).write_text(
                    json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
                inbox = AGENT_INBOX / (task_id + ".json")
                if inbox.exists():
                    item = json.loads(inbox.read_text(encoding="utf-8"))
                    item["status"] = status
                    inbox.write_text(json.dumps(item, ensure_ascii=False, indent=2), encoding="utf-8")
                self._json({"ok": True})
            except Exception as e:
                self._json({"ok": False, "error": str(e)}, 400)
            return
        if path == "/api/state":
            try:
                data = self._read_json()
                save_data(data)
                self._json({"ok": True})
            except Exception as e:
                self._json({"ok": False, "error": str(e)}, 400)
            return
        if path == "/api/mirror/append":
            try:
                payload = self._read_json()
                append_mirror(payload.get("kind"), payload.get("item"))
                self._json({"ok": True})
            except Exception as e:
                self._json({"ok": False, "error": str(e)}, 400)
            return
        if path == "/api/mirror/rebuild":
            try:
                payload = self._read_json()
                result = rebuild_mirror(payload.get("state") or load_data())
                self._json({"ok": True, **result})
            except Exception as e:
                self._json({"ok": False, "error": str(e)}, 400)
            return
        if path == "/api/summary/run":
            try:
                payload = self._read_json()
                day = str(payload.get("date") or "").strip() or date.today().isoformat()
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
                    raise ValueError("日期格式应为 YYYY-MM-DD")
                record = run_daily_summary(day)
                self._json({"ok": True, "record": record})
            except Exception as e:
                self._json({"ok": False, "error": str(e)}, 500)
            return
        self._json({"ok": False, "error": "not found"}, 404)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    argv = sys.argv[1:]
    # CLI：python server.py --summary [YYYY-MM-DD] 只生成总结后退出（供定时自动化/补生成调用）
    if "--summary" in argv:
        i = argv.index("--summary")
        day = argv[i + 1] if len(argv) > i + 1 and not argv[i + 1].startswith("-") else None
        try:
            rec = run_daily_summary(day)
            print(json.dumps({"ok": True, "date": rec["date"],
                              "counts": rec["counts"]}, ensure_ascii=False))
            sys.exit(0)
        except Exception as e:
            print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
            sys.exit(1)

    host = "127.0.0.1"
    if "--lan" in argv:
        argv = [a for a in argv if a != "--lan"]
        host = "0.0.0.0"
    if "--token" in argv:
        i = argv.index("--token")
        ACCESS_TOKEN = argv[i + 1] if len(argv) > i + 1 else ""
        del argv[i:i + 2]
    port = int(next((a for a in argv if a.isdigit()), 8765))
    extra_ports = []
    if "--ports" in argv:
        i = argv.index("--ports")
        if len(argv) > i + 1:
            extra_ports = [int(p) for p in argv[i + 1].split(",") if p.strip().isdigit()]
            extra_ports = [p for p in extra_ports if p != port]

    threading.Thread(target=summary_scheduler, daemon=True).start()
    shown_host = host if host != "0.0.0.0" else "127.0.0.1"
    print(f"Workbench server: http://{shown_host}:{port}")
    if host == "0.0.0.0":
        lan_ips = []
        try:
            import socket
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            lan_ips = [s.getsockname()[0]]
            s.close()
        except Exception:
            pass
        print(f"LAN access: http://{lan_ips[0] if lan_ips else '<本机IP>'}:{port}"
              + (f"/?t={ACCESS_TOKEN}" if ACCESS_TOKEN else ""))
        print("访问口令: " + ("已启用" if ACCESS_TOKEN else "未启用（同一 Wi-Fi 下任何人可读写，建议加 --token）"))
    for p in extra_ports:
        try:
            srv = ThreadingHTTPServer((host, p), Handler)
            threading.Thread(target=srv.serve_forever, daemon=True).start()
            print(f"Extra port: {p}")
        except Exception as e:
            print(f"Extra port {p} failed: {e}")
    print(f"Data file: {DATA_FILE}")
    print(f"Vault dir: {vault_dir()}")
    print("Daily summary scheduler: on (22:00)")
    ThreadingHTTPServer((host, port), Handler).serve_forever()
