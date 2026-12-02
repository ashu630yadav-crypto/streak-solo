#!/usr/bin/env python3
"""
Streak Solo — a daily habit tracker for one person.

Zero dependencies: only Python 3 is needed.

Run:
    python server.py
    python server.py --port 8100
    python server.py --no-browser

Data is saved in data.json in this folder.
"""

from __future__ import annotations

import argparse
import base64
import copy
import json
import os
import re
import socket
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import webbrowser
from datetime import date, datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(BASE_DIR, "public")
DATA_FILE = os.path.join(BASE_DIR, "data.json")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
USERS = ("me",)
MAX_TASKS = 60
MAX_GOALS = 60
CATEGORIES = ("programming", "academics", "fitness", "reading", "growth", "other")
JOURNAL_FIELDS = ("accomplished", "learned", "distraction", "improve", "gratitude")
LOCK = threading.Lock()
LAN_URL = ""

# Optional remote persistence for Render (or any hosted environment).
# When these are set, data.json lives in a private GitHub repository instead
# of only on the web service's ephemeral filesystem.
REMOTE_DATA_REPO = os.environ.get("STREAK_DATA_REPO", "").strip()
REMOTE_DATA_BRANCH = os.environ.get("STREAK_DATA_BRANCH", "main").strip() or "main"
REMOTE_DATA_PATH = os.environ.get("STREAK_DATA_PATH", "data.json").strip().strip("/") or "data.json"
GITHUB_DATA_TOKEN = os.environ.get("STREAK_GITHUB_TOKEN", "").strip()
REMOTE_DATA_ENABLED = bool(REMOTE_DATA_REPO and GITHUB_DATA_TOKEN)
_REMOTE_CACHE = None
_REMOTE_SHA = None


# ---------------------------------------------------------------------------
# Data
# ---------------------------------------------------------------------------

def make_id() -> str:
    return "t" + datetime.now().strftime("%y%m%d%H%M%S") + os.urandom(2).hex()


def make_goal_id() -> str:
    return "g" + datetime.now().strftime("%y%m%d%H%M%S") + os.urandom(2).hex()


def default_data() -> dict:
    today = date.today().isoformat()
    return {
        "version": 2,
        "names": {"me": "Me"},
        "tasks": [
            {"id": make_id(), "title": "Study", "emoji": "📚", "category": "academics", "created": today},
            {"id": make_id(), "title": "Book reading", "emoji": "📖", "category": "reading", "created": today},
            {"id": make_id(), "title": "Workout", "emoji": "🏃", "category": "fitness", "created": today},
        ],
        "records": {},
        "journal": {},
        "goals": [],
    }


def infer_category(title: str, emoji: str) -> str:
    """Give older tasks a sensible category without overwriting a user's choice."""
    text = (title or "").lower()
    if emoji in ("💻", "🧑‍💻"):
        return "programming"
    if emoji in ("📚", "📝"):
        return "academics"
    if emoji in ("🏃", "💪", "🧘", "🥗", "💧"):
        return "fitness"
    if emoji == "📖":
        return "reading"
    if emoji in ("🧠", "✍️", "🎯", "🗣️", "🙏"):
        return "growth"
    if any(word in text for word in ("code", "coding", "program", "dsa", "java", "python", "web", "developer")):
        return "programming"
    if any(word in text for word in ("study", "exam", "revise", "revision", "dbms", "college", "academic")):
        return "academics"
    if any(word in text for word in ("walk", "run", "workout", "gym", "exercise", "fitness", "yoga")):
        return "fitness"
    if any(word in text for word in ("read", "book", "article")):
        return "reading"
    if any(word in text for word in ("learn", "communicat", "journal", "reflect", "growth", "habit")):
        return "growth"
    return "other"


def clean_category(value, title: str = "", emoji: str = "") -> str:
    if isinstance(value, str) and value in CATEGORIES:
        return value
    return infer_category(title, emoji)


def clean_journal_text(value, max_len: int = 1500) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.split()).strip()[:max_len]


def clean_goal_title(value) -> str:
    if not isinstance(value, str):
        raise ApiError("Enter a goal title.")
    value = " ".join(value.split()).strip()
    if not value:
        raise ApiError("Goal title can't be empty.")
    return value[:100]


def clean_goal_text(value, max_len: int = 24) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.split()).strip()[:max_len]


def clean_int(value, field: str, minimum: int, maximum: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise ApiError(f"{field} must be a number.")
    if number < minimum or number > maximum:
        raise ApiError(f"{field} must be between {minimum} and {maximum}.")
    return number


def parse_goal_day(value, field: str) -> str:
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ApiError(f"Choose a valid {field}.")
    try:
        day = date.fromisoformat(value)
    except ValueError:
        raise ApiError(f"Choose a valid {field}.")
    if day < date(2000, 1, 1) or day > date.today() + timedelta(days=365 * 20):
        raise ApiError(f"Choose a valid {field}.")
    return day.isoformat()


def valid_day_string(value) -> bool:
    if not isinstance(value, str) or not DATE_RE.match(value):
        return False
    try:
        date.fromisoformat(value)
        return True
    except ValueError:
        return False


def clean_name(value, fallback: str) -> str:
    if not isinstance(value, str):
        return fallback
    value = " ".join(value.split()).strip()
    return value[:24] or fallback


def clean_title(value) -> str:
    if not isinstance(value, str):
        raise ApiError("Enter a task name.")
    value = " ".join(value.split()).strip()
    if not value:
        raise ApiError("Task name can't be empty.")
    return value[:80]


def clean_emoji(value) -> str:
    if not isinstance(value, str) or not value.strip():
        return "🎯"
    return value.strip()[:8]


def _write_local_text(text: str) -> None:
    """Write atomically, retrying briefly if OneDrive or antivirus locks the file."""
    tmp = DATA_FILE + ".tmp"
    last_error = None
    for attempt in range(5):
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                f.write(text)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, DATA_FILE)
            return
        except OSError as exc:
            last_error = exc
            time.sleep(0.08 * (attempt + 1))
    raise last_error or OSError("Could not write data.json")


def _write_local_data(data: dict) -> None:
    _write_local_text(json.dumps(data, ensure_ascii=False, indent=2))


def _github_request(method: str, url: str, payload=None) -> dict:
    body = None
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {GITHUB_DATA_TOKEN}",
        "User-Agent": "streak-solo",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.urlopen(request, timeout=20) as response:
        raw = response.read().decode("utf-8")
    return json.loads(raw) if raw else {}


def _remote_contents_url() -> str:
    return (
        f"https://api.github.com/repos/{REMOTE_DATA_REPO}/contents/"
        f"{quote(REMOTE_DATA_PATH, safe='/')}"
    )


def _remote_read_text():
    global _REMOTE_SHA
    url = _remote_contents_url() + "?ref=" + quote(REMOTE_DATA_BRANCH, safe="")
    try:
        payload = _github_request("GET", url)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            _REMOTE_SHA = None
            return None
        raise
    _REMOTE_SHA = payload.get("sha")
    content = payload.get("content")
    if not content:
        return None
    return base64.b64decode(content).decode("utf-8")


def _remote_write_text(text: str) -> None:
    global _REMOTE_SHA
    for attempt in range(3):
        payload = {
            "message": "Update Streak Solo data",
            "content": base64.b64encode(text.encode("utf-8")).decode("ascii"),
            "branch": REMOTE_DATA_BRANCH,
        }
        if _REMOTE_SHA:
            payload["sha"] = _REMOTE_SHA
        try:
            result = _github_request("PUT", _remote_contents_url(), payload)
            _REMOTE_SHA = (result.get("content") or {}).get("sha")
            return
        except urllib.error.HTTPError as exc:
            if exc.code in (409, 422) and attempt < 2:
                _remote_read_text()
                continue
            raise


def _read_remote_data() -> dict:
    global _REMOTE_CACHE
    if _REMOTE_CACHE is not None:
        return copy.deepcopy(_REMOTE_CACHE)

    text = _remote_read_text()
    if text is None:
        data = default_data()
        write_data(data)
        return copy.deepcopy(_REMOTE_CACHE if _REMOTE_CACHE is not None else data)

    try:
        json.loads(text)
    except json.JSONDecodeError as exc:
        raise OSError(f"Remote data.json is not valid JSON: {exc}") from exc

    _write_local_text(text)
    data = read_data(use_remote=False)
    _REMOTE_CACHE = copy.deepcopy(data)
    return data


def write_data(data: dict) -> None:
    text = json.dumps(data, ensure_ascii=False, indent=2)
    if not REMOTE_DATA_ENABLED:
        _write_local_text(text)
        return

    global _REMOTE_CACHE
    try:
        _remote_write_text(text)
    except Exception:
        try:
            _write_local_text(text)
        except OSError:
            pass
        raise
    _REMOTE_CACHE = copy.deepcopy(data)
    try:
        _write_local_text(text)
    except OSError as exc:
        print(f"[warn] could not write local data backup: {exc}", file=sys.stderr)


def read_data(use_remote: bool = True) -> dict:
    if use_remote and REMOTE_DATA_ENABLED:
        return _read_remote_data()

    if not os.path.exists(DATA_FILE):
        data = default_data()
        write_data(data)
        return data

    data = None
    last_error = None
    for attempt in range(5):
        try:
            with open(DATA_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            break
        except json.JSONDecodeError as exc:
            backup = DATA_FILE + ".broken-" + datetime.now().strftime("%Y%m%d%H%M%S")
            os.replace(DATA_FILE, backup)
            print(f"[warn] could not read data.json ({exc}); backup: {backup}", file=sys.stderr)
            data = default_data()
            write_data(data)
            return data
        except OSError as exc:
            last_error = exc
            time.sleep(0.08 * (attempt + 1))
    if data is None:
        raise last_error or OSError("Could not read data.json")

    if not isinstance(data, dict):
        data = default_data()

    names = data.get("names") if isinstance(data.get("names"), dict) else {}
    data["names"] = {"me": clean_name(names.get("me"), "Me")}

    tasks = data.get("tasks") if isinstance(data.get("tasks"), list) else []
    fixed_tasks = []
    for task in tasks:
        if not isinstance(task, dict) or not task.get("id") or not task.get("title"):
            continue
        title = str(task["title"])[:80]
        emoji = clean_emoji(task.get("emoji"))
        fixed_tasks.append({
            "id": str(task["id"])[:64],
            "title": title,
            "emoji": emoji,
            "category": clean_category(task.get("category"), title, emoji),
            "created": str(task.get("created") or date.today().isoformat())[:10],
        })
    data["tasks"] = fixed_tasks[:MAX_TASKS]

    task_ids = {task["id"] for task in data["tasks"]}
    records = data.get("records") if isinstance(data.get("records"), dict) else {}
    fixed_records = {}
    for task_id in task_ids:
        per_task = records.get(task_id)
        if not isinstance(per_task, dict):
            continue
        per_user = per_task.get("me")
        if not isinstance(per_user, dict):
            continue
        clean_records = {
            str(day): status
            for day, status in per_user.items()
            if valid_day_string(day) and status in ("done", "missed")
        }
        if clean_records:
            fixed_records[task_id] = {"me": clean_records}
    data["records"] = fixed_records

    journal = data.get("journal") if isinstance(data.get("journal"), dict) else {}
    fixed_journal = {}
    today = date.today()
    for day, entry in journal.items():
        if not valid_day_string(day) or not isinstance(entry, dict):
            continue
        try:
            if date.fromisoformat(day) > today:
                continue
        except ValueError:
            continue
        cleaned = {field: clean_journal_text(entry.get(field)) for field in JOURNAL_FIELDS}
        try:
            rating = int(entry.get("rating") or 0)
        except (TypeError, ValueError):
            rating = 0
        rating = max(0, min(10, rating))
        if any(cleaned.values()) or rating:
            fixed_journal[day] = {
                **cleaned,
                "rating": rating,
                "updated": str(entry.get("updated") or "")[:32],
            }
    data["journal"] = fixed_journal

    goals = data.get("goals") if isinstance(data.get("goals"), list) else []
    fixed_goals = []
    seen_goal_ids = set()
    for goal in goals:
        if not isinstance(goal, dict):
            continue
        title = str(goal.get("title") or "").strip()[:100]
        if not title:
            continue
        try:
            target = max(1, int(goal.get("target") or 1))
        except (TypeError, ValueError):
            target = 1
        try:
            current = max(0, int(goal.get("current") or 0))
        except (TypeError, ValueError):
            current = 0
        current = min(current, target)
        start = str(goal.get("start") or "")[:10]
        deadline = str(goal.get("deadline") or "")[:10]
        if not valid_day_string(start):
            start = today.isoformat()
        if not valid_day_string(deadline):
            deadline = (today + timedelta(days=30)).isoformat()
        goal_id = str(goal.get("id") or make_goal_id())[:64]
        if goal_id in seen_goal_ids:
            goal_id = make_goal_id()
        seen_goal_ids.add(goal_id)
        related = goal.get("taskIds") if isinstance(goal.get("taskIds"), list) else []
        fixed_goals.append({
            "id": goal_id,
            "title": title,
            "target": target,
            "current": current,
            "unit": clean_goal_text(goal.get("unit"), 24) or "units",
            "start": start,
            "deadline": deadline,
            "category": clean_category(goal.get("category"), title),
            "taskIds": [str(item)[:64] for item in related if str(item) in task_ids][:MAX_TASKS],
            "status": "done" if current >= target else "active",
            "created": str(goal.get("created") or today.isoformat())[:10],
        })
    data["goals"] = fixed_goals[:MAX_GOALS]
    data["version"] = 2
    return data


def snapshot_from(data: dict) -> dict:
    return {
        "version": data.get("version", 2),
        "names": data["names"],
        "tasks": data["tasks"],
        "records": data["records"],
        "journal": data.get("journal", {}),
        "goals": data.get("goals", []),
        "categories": list(CATEGORIES),
        "today": date.today().isoformat(),
        "lanUrl": LAN_URL,
    }


def get_snapshot() -> dict:
    with LOCK:
        return snapshot_from(read_data())


# ---------------------------------------------------------------------------
# API handlers
# ---------------------------------------------------------------------------

class ApiError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def parse_day(value) -> date:
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ApiError("Invalid date.")
    try:
        day = date.fromisoformat(value)
    except ValueError:
        raise ApiError("Invalid date.")
    today = date.today()
    if day > today:
        raise ApiError("You can't mark a future date.")
    if day < today - timedelta(days=365 * 5):
        raise ApiError("That date is too far in the past.")
    return day


def handle_mark(body: dict) -> dict:
    task_id = str(body.get("taskId") or "")
    user = body.get("user")
    day = parse_day(body.get("date"))
    if "status" not in body:
        raise ApiError("Status is missing.")
    status = body.get("status")
    if user not in USERS:
        raise ApiError("Invalid user.")
    if status not in ("done", "missed", None):
        raise ApiError("Status must be done, missed, or null.")

    with LOCK:
        data = read_data()
        if not any(t["id"] == task_id for t in data["tasks"]):
            raise ApiError("Task not found. Refresh the page and try again.", 404)

        records = data["records"]
        per_task = records.setdefault(task_id, {})
        per_user = per_task.setdefault(user, {})
        if status is None:
            per_user.pop(day.isoformat(), None)
        else:
            per_user[day.isoformat()] = status

        if not per_user:
            per_task.pop(user, None)
        if not per_task:
            records.pop(task_id, None)

        write_data(data)
        return snapshot_from(data)


def handle_add_task(body: dict) -> dict:
    title = clean_title(body.get("title"))
    emoji = clean_emoji(body.get("emoji"))
    category = clean_category(body.get("category"), title, emoji)

    with LOCK:
        data = read_data()
        if len(data["tasks"]) >= MAX_TASKS:
            raise ApiError(f"You can add at most {MAX_TASKS} tasks.")
        data["tasks"].append({
            "id": make_id(),
            "title": title,
            "emoji": emoji,
            "category": category,
            "created": date.today().isoformat(),
        })
        write_data(data)
        return snapshot_from(data)


def handle_update_task(body: dict) -> dict:
    task_id = str(body.get("taskId") or "")
    title = clean_title(body.get("title"))
    emoji = clean_emoji(body.get("emoji"))
    category = clean_category(body.get("category"), title, emoji)

    with LOCK:
        data = read_data()
        task = next((t for t in data["tasks"] if t["id"] == task_id), None)
        if not task:
            raise ApiError("Task not found.", 404)
        task["title"] = title
        task["emoji"] = emoji
        task["category"] = category
        write_data(data)
        return snapshot_from(data)


def handle_delete_task(body: dict) -> dict:
    task_id = str(body.get("taskId") or "")
    with LOCK:
        data = read_data()
        before = len(data["tasks"])
        data["tasks"] = [t for t in data["tasks"] if t["id"] != task_id]
        if len(data["tasks"]) == before:
            raise ApiError("Task not found.", 404)
        data["records"].pop(task_id, None)
        for goal in data["goals"]:
            goal["taskIds"] = [item for item in goal.get("taskIds", []) if item != task_id]
        write_data(data)
        return snapshot_from(data)


def handle_names(body: dict) -> dict:
    raw = body.get("me")
    if not isinstance(raw, str) or not raw.strip():
        raise ApiError("Enter your name.")
    with LOCK:
        data = read_data()
        data["names"]["me"] = clean_name(raw, data["names"]["me"])
        write_data(data)
        return snapshot_from(data)


def handle_journal(body: dict) -> dict:
    day = parse_day(body.get("date")).isoformat()
    entry = {field: clean_journal_text(body.get(field)) for field in JOURNAL_FIELDS}
    try:
        rating = int(body.get("rating") or 0)
    except (TypeError, ValueError):
        raise ApiError("Day rating must be a number from 1 to 10.")
    if rating < 0 or rating > 10:
        raise ApiError("Day rating must be a number from 1 to 10.")

    with LOCK:
        data = read_data()
        if not any(entry.values()) and rating == 0:
            data["journal"].pop(day, None)
        else:
            data["journal"][day] = {
                **entry,
                "rating": rating,
                "updated": datetime.now().isoformat(timespec="seconds"),
            }
        write_data(data)
        return snapshot_from(data)


def handle_goal_save(body: dict) -> dict:
    title = clean_goal_title(body.get("title"))
    target = clean_int(body.get("target"), "Target", 1, 1_000_000)
    current = clean_int(body.get("current") or 0, "Current progress", 0, 1_000_000)
    current = min(current, target)
    unit = clean_goal_text(body.get("unit"), 24) or "units"
    start = parse_goal_day(body.get("start"), "start date")
    deadline = parse_goal_day(body.get("deadline"), "deadline")
    if deadline < start:
        raise ApiError("Deadline can't be before the start date.")
    category = clean_category(body.get("category"), title)
    raw_task_ids = body.get("taskIds") if isinstance(body.get("taskIds"), list) else []

    with LOCK:
        data = read_data()
        valid_task_ids = {task["id"] for task in data["tasks"]}
        related = []
        for task_id in raw_task_ids:
            task_id = str(task_id)
            if task_id in valid_task_ids and task_id not in related:
                related.append(task_id)

        goal_id = str(body.get("id") or "")
        if goal_id:
            goal = next((item for item in data["goals"] if item["id"] == goal_id), None)
            if not goal:
                raise ApiError("Goal not found.", 404)
        else:
            if len(data["goals"]) >= MAX_GOALS:
                raise ApiError(f"You can add at most {MAX_GOALS} goals.")
            goal = {
                "id": make_goal_id(),
                "created": date.today().isoformat(),
                "start": start,
                "deadline": deadline,
                "title": title,
                "target": target,
                "current": current,
                "unit": unit,
                "category": category,
                "taskIds": related,
                "status": "active",
            }
            data["goals"].append(goal)

        goal.update({
            "title": title,
            "target": target,
            "current": current,
            "unit": unit,
            "start": start,
            "deadline": deadline,
            "category": category,
            "taskIds": related,
            "status": "done" if current >= target else "active",
        })
        write_data(data)
        return snapshot_from(data)


def handle_goal_delete(body: dict) -> dict:
    goal_id = str(body.get("id") or "")
    with LOCK:
        data = read_data()
        before = len(data["goals"])
        data["goals"] = [goal for goal in data["goals"] if goal["id"] != goal_id]
        if len(data["goals"]) == before:
            raise ApiError("Goal not found.", 404)
        write_data(data)
        return snapshot_from(data)


# ---------------------------------------------------------------------------
# HTTP server
# ---------------------------------------------------------------------------

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def log_message(self, fmt, *args):  # keep the console clean while polling
        pass

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def send_json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError("Invalid request.")
        if length > 100_000:
            raise ApiError("Request is too large.", 413)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ApiError("Invalid JSON.")
        if not isinstance(parsed, dict):
            raise ApiError("JSON object required.")
        return parsed

    # -- routes ---------------------------------------------------------

    def do_GET(self):
        path = urlparse(self.path).path
        try:
            if path == "/api/data":
                self.send_json(get_snapshot())
                return
            if path == "/api/health":
                self.send_json({"ok": True, "today": date.today().isoformat()})
                return
            if path == "/api/export":
                with LOCK:
                    data = read_data()
                body = json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header(
                    "Content-Disposition",
                    f'attachment; filename="streak-solo-backup-{date.today().isoformat()}.json"',
                )
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass
                return
            super().do_GET()
        except Exception:
            traceback.print_exc()
            self.send_json({"error": "Something went wrong on the server."}, 500)

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = self.read_json()
            if path == "/api/mark":
                self.send_json(handle_mark(body))
            elif path == "/api/tasks":
                self.send_json(handle_add_task(body))
            elif path == "/api/tasks/update":
                self.send_json(handle_update_task(body))
            elif path == "/api/tasks/delete":
                self.send_json(handle_delete_task(body))
            elif path == "/api/names":
                self.send_json(handle_names(body))
            elif path == "/api/journal":
                self.send_json(handle_journal(body))
            elif path == "/api/goals/save":
                self.send_json(handle_goal_save(body))
            elif path == "/api/goals/delete":
                self.send_json(handle_goal_delete(body))
            else:
                raise ApiError("Unknown endpoint.", 404)
        except ApiError as exc:
            self.send_json({"error": str(exc)}, exc.status)
        except Exception:
            traceback.print_exc()
            self.send_json({"error": "Something went wrong on the server."}, 500)


def get_lan_ip() -> str:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
        finally:
            sock.close()
    except OSError:
        try:
            return socket.gethostbyname(socket.gethostname())
        except OSError:
            return "127.0.0.1"


def find_running_instance(start_port: int):
    """Find an already running Streak Solo so a duplicate server doesn't start."""
    for port in range(start_port, start_port + 20):
        try:
            with urllib.request.urlopen(
                f"http://127.0.0.1:{port}/api/health", timeout=0.35
            ) as response:
                data = json.loads(response.read().decode("utf-8"))
                if data.get("ok") is True:
                    return port
        except Exception:
            continue
    return None


def make_server(host: str, start_port: int):
    for port in range(start_port, start_port + 20):
        try:
            server = ThreadingHTTPServer((host, port), Handler)
            return server, port
        except OSError:
            continue
    raise SystemExit(
        f"Ports {start_port}-{start_port + 19} are all busy. Use --port to pick another one."
    )


def main() -> None:
    global LAN_URL

    try:
        default_port = int(os.environ.get("PORT", "8100"))
    except ValueError:
        default_port = 8100

    parser = argparse.ArgumentParser(description="Streak Solo local server")
    parser.add_argument("--port", type=int, default=default_port, help=f"port (default: {default_port})")
    parser.add_argument("--host", default="0.0.0.0", help="host (default: 0.0.0.0)")
    parser.add_argument("--no-browser", action="store_true", help="don't open the browser automatically")
    args = parser.parse_args()

    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    running_port = find_running_instance(args.port)
    if running_port:
        print()
        print(f"  🔥 Streak Solo is already running: http://localhost:{running_port}")
        print("  Open that tab — no need to start another server.")
        print()
        if not args.no_browser:
            webbrowser.open(f"http://localhost:{running_port}")
        return

    server, port = make_server(args.host, args.port)
    lan_ip = get_lan_ip()
    LAN_URL = f"http://{lan_ip}:{port}"

    print()
    print("  🔥 Streak Solo is running!")
    print()
    print(f"  On this computer : http://localhost:{port}")
    print(f"  On your phone    : {LAN_URL}")
    if REMOTE_DATA_ENABLED:
        print(f"  Cloud data       : {REMOTE_DATA_REPO}/{REMOTE_DATA_PATH}")
    print()
    print("  Open the phone link while both devices are on the same Wi-Fi.")
    print("  Press Ctrl+C to stop the server.")
    print()

    if not args.no_browser:
        threading.Timer(0.9, lambda: webbrowser.open(f"http://localhost:{port}")).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Bye! Your data is safe. 👋")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
