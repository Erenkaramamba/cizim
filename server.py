"""Yarım Yarım - iki kişilik ortak çizim prototipi.

Sadece Python standart kütüphanesiyle çalışır:
    python server.py
Sonra tarayıcıda http://localhost:8000 adresini aç.
"""

import json
import os
import random
import re
import secrets
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8000"))
ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(ROOT, "public")
DATA_FILE = os.path.join(ROOT, "data", "rooms.json")

MAX_IMAGE_BYTES = 1_500_000      # tek yarım için en fazla ~1,5 MB data URL
REPORTS_TO_HIDE = 3              # bu kadar şikayette galeriden kaldır
WAITING_TTL = 60 * 60 * 24       # alt yarısı çizilmeyen oyunlar 24 saat bekler
DATA_URL = re.compile(r"^data:image/(png|webp|jpeg);base64,[A-Za-z0-9+/=]+$")

THEMES = [
    "uzaylı aşçı", "dans eden ağaç", "süper kahraman kedi", "robot dinozor",
    "denizaltıda pazar yeri", "korkak ejderha", "tatildeki hayalet",
    "uçan balık", "kral salyangoz", "spor yapan kaktüs", "büyücü penguen",
    "şapkalı dağ", "dedektif köpek", "bulutların üstünde şehir",
    "gitar çalan ahtapot", "korsan tavuk",
]

lock = threading.Lock()
rooms = {}


def load():
    global rooms
    try:
        with open(DATA_FILE, encoding="utf-8") as f:
            rooms = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        rooms = {}


def save():
    os.makedirs(os.path.dirname(DATA_FILE), exist_ok=True)
    tmp = DATA_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(rooms, f)
    os.replace(tmp, DATA_FILE)


def valid_image(value):
    return isinstance(value, str) and len(value) <= MAX_IMAGE_BYTES and DATA_URL.match(value)


def public_view(room):
    """Oyunculara gönderilen kısım. Üst yarı oyun bitene kadar gizli kalır."""
    view = {
        "id": room["id"],
        "theme": room["theme"],
        "status": room["status"],
        "created": room["created"],
        # "v": sol/sağ yarı (16:9 yatay), "h": eski üst/alt yarı düzeni
        "layout": room.get("layout", "h"),
    }
    if room["status"] == "done":
        view["top"] = room["top"]
        view["bottom"] = room["bottom"]
    else:
        view["strip"] = room["strip"]
    return view


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC, **kwargs)

    def log_message(self, fmt, *args):
        pass  # konsolu sessiz tut

    # --- yardımcılar -------------------------------------------------------
    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_IMAGE_BYTES * 2 + 10_000:
            return None
        try:
            return json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError):
            return None

    # --- yönlendirme -------------------------------------------------------
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/theme":
            return self.send_json(200, {"theme": random.choice(THEMES)})
        if path == "/api/gallery":
            return self.gallery()
        if path == "/api/random":
            return self.random_room()
        m = re.fullmatch(r"/api/rooms/([A-Za-z0-9_-]{6,20})", path)
        if m:
            with lock:
                room = rooms.get(m.group(1))
                if not room or room.get("hidden"):
                    return self.send_json(404, {"error": "Oyun bulunamadı."})
                return self.send_json(200, public_view(room))
        if path.startswith("/api/"):
            return self.send_json(404, {"error": "Bulunamadı."})
        if not os.path.splitext(path)[1]:
            self.path = "/index.html"  # tek sayfalık uygulama
        return super().do_GET()

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        data = self.read_json()
        if data is None:
            return self.send_json(400, {"error": "Geçersiz istek."})
        if path == "/api/rooms":
            return self.create_room(data)
        m = re.fullmatch(r"/api/rooms/([A-Za-z0-9_-]{6,20})/(bottom|report)", path)
        if m:
            if m.group(2) == "bottom":
                return self.finish_room(m.group(1), data)
            return self.report_room(m.group(1), data)
        return self.send_json(404, {"error": "Bulunamadı."})

    # --- işlemler ----------------------------------------------------------
    def create_room(self, data):
        top, strip = data.get("top"), data.get("strip")
        theme = str(data.get("theme") or random.choice(THEMES))[:60]
        player = str(data.get("player") or "")[:40]
        if not (valid_image(top) and valid_image(strip)):
            return self.send_json(400, {"error": "Çizim okunamadı."})
        room_id = secrets.token_urlsafe(6)
        room = {
            "id": room_id, "theme": theme, "status": "waiting", "layout": "v",
            "top": top, "strip": strip, "bottom": None,
            "topPlayer": player, "bottomPlayer": None,
            "public": bool(data.get("public", True)),
            "created": int(time.time()), "finished": None,
            "reports": [], "hidden": False,
        }
        with lock:
            rooms[room_id] = room
            save()
        return self.send_json(201, {"id": room_id})

    def finish_room(self, room_id, data):
        bottom = data.get("bottom")
        player = str(data.get("player") or "")[:40]
        if not valid_image(bottom):
            return self.send_json(400, {"error": "Çizim okunamadı."})
        with lock:
            room = rooms.get(room_id)
            if not room or room.get("hidden"):
                return self.send_json(404, {"error": "Oyun bulunamadı."})
            if room["status"] != "waiting":
                return self.send_json(409, {"error": "Bu resmin diğer yarısını başka biri tamamladı."})
            if player and player == room["topPlayer"]:
                return self.send_json(403, {"error": "Kendi resminin diğer yarısını çizemezsin. Linki bir arkadaşına gönder."})
            room.update(bottom=bottom, bottomPlayer=player, status="done", finished=int(time.time()))
            room.pop("claimed", None)
            save()
            return self.send_json(200, public_view(room))

    def report_room(self, room_id, data):
        player = str(data.get("player") or "anon")[:40]
        with lock:
            room = rooms.get(room_id)
            if not room:
                return self.send_json(404, {"error": "Oyun bulunamadı."})
            if player not in room["reports"]:
                room["reports"].append(player)
            if len(room["reports"]) >= REPORTS_TO_HIDE:
                room["hidden"] = True
            save()
        return self.send_json(200, {"ok": True})

    def random_room(self):
        """Başkasının bekleyen bir üst yarısını ver. Aynı odayı iki kişiye
        aynı anda vermemek için kısa süreli bir 'rezervasyon' tutulur."""
        player = ""
        if "?" in self.path:
            m = re.search(r"player=([A-Za-z0-9_-]{1,40})", self.path)
            player = m.group(1) if m else ""
        now = int(time.time())
        with lock:
            candidates = [
                r for r in rooms.values()
                if r["status"] == "waiting" and r["public"] and not r["hidden"]
                and r.get("layout", "h") == "v"
                and r["topPlayer"] != player
                and now - r["created"] < WAITING_TTL
                and r.get("claimed", 0) < now
            ]
            if not candidates:
                return self.send_json(200, {"id": None})
            room = random.choice(candidates)
            room["claimed"] = now + 5 * 60  # 5 dk boyunca başkasına verme
            return self.send_json(200, {"id": room["id"]})

    def gallery(self):
        with lock:
            done = [r for r in rooms.values() if r["status"] == "done" and r["public"] and not r["hidden"]]
            done.sort(key=lambda r: r["finished"] or 0, reverse=True)
            items = [public_view(r) for r in done[:24]]
        return self.send_json(200, {"items": items})


if __name__ == "__main__":
    load()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"Yarım Yarım çalışıyor: http://localhost:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
