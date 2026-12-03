import json
import os
import re
import sys
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
DATA_FILE = DATA_DIR / "data.json"
DEFAULT_VAULT_DIR = ROOT / "obsidian-vault"
AGENT_DIR = ROOT / ".workbuddy" / "agent"
AGENT_INBOX = AGENT_DIR / "inbox"
AGENT_OUTBOX = AGENT_DIR / "outbox"
DATA_DIR.mkdir(parents=True, exist_ok=True)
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


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        pass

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
        super().do_GET()

    def do_POST(self):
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
        self._json({"ok": False, "error": "not found"}, 404)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    print(f"Workbench server: http://127.0.0.1:{port}")
    print(f"Data file: {DATA_FILE}")
    print(f"Vault dir: {vault_dir()}")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
