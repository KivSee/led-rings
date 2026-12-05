#!/usr/bin/env python3
"""Local backend for the Section Splitter.

Serves www/, browses the disk for audio, runs the analysis scripts as
background jobs, and stores projects as JSON files.

  python server.py [--port 4411]
"""
import argparse
import hashlib
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs, unquote

ROOT = Path(__file__).resolve().parent
WWW = ROOT / "www"
PROJECTS = ROOT / "projects"
CACHE = ROOT / "cache"
FRAMES = CACHE / "frames"          # one folder of stills per export, handed to ffmpeg
VIDEOS = ROOT / "videos"           # where the finished films land
for d in (PROJECTS, CACHE):
    d.mkdir(exist_ok=True)

def _find(*names):
    """The led-rings repo, whether this tool sits inside it or beside it."""
    for base in (ROOT.parent, ROOT.parent.parent):
        p = base.joinpath(*names)
        if p.is_dir():
            return p
        p = base / "led-rings" / Path(*names)
        if p.is_dir():
            return p
    return ROOT.parent / Path(*names)

PRESETS = _find("presets")                            # the ring presets, straight from the repo
AUDIO_EXT = {".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wma", ".aiff", ".aif"}
START_DIRS = [p for p in [Path("F:/Music"), Path.home() / "Music", ROOT / "songs"] if p.exists()]

PYTHON = os.environ.get("ANALYZE_PYTHON") or str(Path.home() / ".virtualenvs/kivsee-tools/Scripts/python.exe")
if not Path(PYTHON).exists():
    PYTHON = sys.executable

JOBS = {}          # id -> {status, log, result, error, label}
JOBS_LOCK = threading.Lock()


# ---------------------------------------------------------------- jobs
def run_job(label, cmd, result_path=None):
    jid = uuid.uuid4().hex[:12]
    with JOBS_LOCK:
        JOBS[jid] = {"id": jid, "label": label, "status": "running", "log": [], "result": None, "error": None}

    def work():
        try:
            proc = subprocess.Popen(
                cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, encoding="utf-8", errors="replace", cwd=str(ROOT),
            )
            for line in proc.stdout:
                line = line.rstrip()
                if not line:
                    continue
                with JOBS_LOCK:
                    JOBS[jid]["log"].append(line)
                    JOBS[jid]["log"] = JOBS[jid]["log"][-60:]
            code = proc.wait()
            with JOBS_LOCK:
                if code != 0:
                    JOBS[jid]["status"] = "error"
                    JOBS[jid]["error"] = "\n".join(JOBS[jid]["log"][-12:]) or f"exit {code}"
                else:
                    # a job may produce something that is not json - a film, say
                    JOBS[jid]["result"] = (json.loads(Path(result_path).read_text(encoding="utf-8"))
                                           if result_path else {"ok": True})
                    JOBS[jid]["status"] = "done"
        except Exception as e:  # noqa: BLE001
            with JOBS_LOCK:
                JOBS[jid]["status"] = "error"
                JOBS[jid]["error"] = repr(e)

    threading.Thread(target=work, daemon=True).start()
    return jid


def cache_key(path, *parts):
    p = Path(path)
    try:
        stat = p.stat()
        sig = f"{p.resolve()}|{stat.st_size}|{int(stat.st_mtime)}|{'|'.join(map(str, parts))}"
    except OSError:
        sig = f"{p}|{'|'.join(map(str, parts))}"
    return hashlib.sha1(sig.encode("utf-8")).hexdigest()[:16]


# how "big" a preset looks: its category plus how much is going on in it
CATEGORY_WEIGHT = {"background": 0.0, "chill": 0.25, "mystery": 0.45, "psychedelic": 0.72, "party": 0.9}


def preset_score(category, data):
    base = CATEGORY_WEIGHT.get(category, 0.5)
    effects = 0
    rings = 0
    motion = 0
    speed = 0.0
    for ring in data.values():
        if not isinstance(ring, dict):
            continue
        es = ring.get("effects") or []
        if es:
            rings += 1
        effects += len(es)
        for e in es:
            keys = [k for k in e if k != "effect_config"]
            if any(k.startswith("snake") or k in ("rainbow", "position_hue") for k in keys):
                motion += 1
            speed = max(speed, float(e.get("effect_config", {}).get("repeat_num") or 0))
    busy = min(1.0, effects / 60) * 0.5 + min(1.0, motion / 12) * 0.3 + min(1.0, speed / 64) * 0.2
    return round(0.72 * base + 0.28 * busy, 4)


def safe_name(s):
    return re.sub(r"[^A-Za-z0-9 _.()\u0590-\u05FF-]", "_", s).strip() or "project"


# ---------------------------------------------------------------- handler
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # ---- helpers
    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def send_file(self, path, download_name=None):
        path = Path(path)
        if not path.is_file():
            return self.send_json({"error": "not found", "path": str(path)}, 404)
        size = path.stat().st_size
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        code = 200
        if rng:
            m = re.match(r"bytes=(\d*)-(\d*)", rng)
            if m:
                g1, g2 = m.group(1), m.group(2)
                if g1:
                    start = int(g1)
                    end = int(g2) if g2 else size - 1
                else:                       # suffix range
                    start = max(0, size - int(g2 or 0))
                end = min(end, size - 1)
                code = 206
        length = max(0, end - start + 1)
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        # the page and its scripts are edited while the tool is open: never let a reload serve an old copy
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        self.end_headers()
        with path.open("rb") as f:
            f.seek(start)
            left = length
            while left > 0:
                chunk = f.read(min(262144, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    # ---- GET
    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        p = unquote(u.path)
        try:
            if p == "/favicon.ico":
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if p.startswith("/api/"):
                return self.api_get(p, q)
            rel = "index.html" if p in ("/", "") else p.lstrip("/")
            target = (WWW / rel).resolve()
            if WWW.resolve() not in target.parents and target != WWW.resolve():
                return self.send_json({"error": "forbidden"}, 403)
            return self.send_file(target)
        except BrokenPipeError:
            pass
        except Exception as e:  # noqa: BLE001
            self.send_json({"error": repr(e)}, 500)

    def api_get(self, p, q):
        if p == "/api/state":
            projects = []
            for f in sorted(PROJECTS.glob("*.json")):
                # a project must never drop out of the list over one odd field:
                # losing it silently looks to the user like the work is gone
                count = lambda v: len(v) if isinstance(v, (list, dict)) else 0
                try:
                    d = json.loads(f.read_text(encoding="utf-8"))
                    projects.append({
                        "id": f.stem, "name": d.get("name", f.stem),
                        "songFile": d.get("songFile"), "sections": count(d.get("sections")),
                        "pois": count(d.get("pois")), "hasChannels": bool(d.get("channelsCache")),
                        "updatedAt": d.get("updatedAt"),
                    })
                except Exception as e:  # noqa: BLE001
                    print(f"  ! {f.name} could not be listed: {e}", flush=True)
                    projects.append({"id": f.stem, "name": f.stem, "songFile": None,
                                     "sections": 0, "pois": 0, "hasChannels": False,
                                     "updatedAt": None, "broken": str(e)})
            projects.sort(key=lambda x: x.get("updatedAt") or "", reverse=True)
            return self.send_json({"projects": projects, "startDirs": [str(d) for d in START_DIRS], "python": PYTHON})

        if p == "/api/presets":
            # every preset in the repo, with a rough intensity score so a song can be graded with them
            out = []
            for f in sorted(PRESETS.glob("*/*.json")):
                try:
                    d = json.loads(f.read_text(encoding="utf-8"))
                except Exception:  # noqa: BLE001
                    continue
                out.append({"id": f"{f.parent.name}/{f.stem}", "category": f.parent.name,
                            "name": f.stem.replace("_", " "), "score": preset_score(f.parent.name, d)})
            out.sort(key=lambda x: x["score"])
            return self.send_json({"presets": out})

        if p.startswith("/api/preset/"):
            rel = p[len("/api/preset/"):]
            parts = [x for x in rel.split("/") if x and x not in ("..", ".")]
            if len(parts) != 2:
                return self.send_json({"error": "bad preset id"}, 400)
            f = PRESETS / parts[0] / f"{parts[1]}.json"
            if not f.is_file():
                return self.send_json({"error": "no such preset", "id": rel}, 404)
            return self.send_json(json.loads(f.read_text(encoding="utf-8")))

        if p == "/api/browse":
            raw = (q.get("dir") or [""])[0]
            if not raw:
                return self.send_json({
                    "dir": "", "parent": None,
                    "dirs": [{"name": str(d), "path": str(d)} for d in START_DIRS], "files": [],
                })
            d = Path(raw)
            if not d.is_dir():
                return self.send_json({"error": "not a folder", "dir": raw}, 400)
            dirs, files = [], []
            try:
                for e in sorted(d.iterdir(), key=lambda x: x.name.lower()):
                    if e.name.startswith("."):
                        continue
                    if e.is_dir():
                        dirs.append({"name": e.name, "path": str(e)})
                    elif e.suffix.lower() in AUDIO_EXT:
                        files.append({"name": e.name, "path": str(e), "size": e.stat().st_size})
            except PermissionError:
                pass
            return self.send_json({
                "dir": str(d), "parent": str(d.parent) if d.parent != d else None,
                "dirs": dirs, "files": files,
            })

        if p == "/api/stemscan":
            # one stem was picked: find its siblings, e.g. "audio [bass].mp3"
            raw = (q.get("path") or [""])[0]
            f = Path(raw)
            if not f.is_file():
                return self.send_json({"error": "not a file", "path": raw}, 400)
            m = re.match(r"^(?P<base>.*?)[ _-]*[\[(](?P<tag>[^\])]+)[\])]\s*$", f.stem)
            found = []
            if m:
                base = m.group("base")
                for e in sorted(f.parent.iterdir(), key=lambda x: x.name.lower()):
                    if not e.is_file() or e.suffix.lower() not in AUDIO_EXT:
                        continue
                    mm = re.match(r"^(?P<base>.*?)[ _-]*[\[(](?P<tag>[^\])]+)[\])]\s*$", e.stem)
                    if mm and mm.group("base") == base:
                        found.append({"id": mm.group("tag").strip().lower(), "path": str(e),
                                      "name": e.name})
            if not found:
                found = [{"id": f.stem.strip().lower(), "path": str(f), "name": f.name}]
            return self.send_json({"stems": found})

        if p == "/api/audio":
            raw = (q.get("path") or [""])[0]
            if not raw or Path(raw).suffix.lower() not in AUDIO_EXT:
                return self.send_json({"error": "bad path"}, 400)
            return self.send_file(raw)

        if p.startswith("/api/job/"):
            jid = p.rsplit("/", 1)[-1]
            with JOBS_LOCK:
                j = JOBS.get(jid)
            if not j:
                return self.send_json({"error": "no such job"}, 404)
            return self.send_json(j)

        if p.startswith("/api/project/"):
            pid = safe_name(unquote(p.rsplit("/", 1)[-1]))
            f = PROJECTS / f"{pid}.json"
            if not f.is_file():
                return self.send_json({"error": "no such project"}, 404)
            d = json.loads(f.read_text(encoding="utf-8"))
            # attach cached channel analysis if it is still on disk
            ck = d.get("channelsCache")
            if ck and (CACHE / f"{ck}.channels.json").is_file():
                d["channels"] = json.loads((CACHE / f"{ck}.channels.json").read_text(encoding="utf-8"))
            return self.send_json(d)

        return self.send_json({"error": "unknown endpoint", "path": p}, 404)

    # ---- POST / DELETE
    def do_POST(self):
        u = urlparse(self.path)
        p = unquote(u.path)
        if p == "/api/export/frame":          # a still, raw - not json
            return self.export_frame(parse_qs(u.query))
        try:
            body = self.read_json()
        except Exception as e:  # noqa: BLE001
            return self.send_json({"error": f"bad json: {e}"}, 400)
        try:
            if p == "/api/analyze":
                path = body.get("path")
                n = int(body.get("sections") or 20)
                if not path or not Path(path).is_file():
                    return self.send_json({"error": "audio file not found", "path": path}, 400)
                key = cache_key(path, "structure", n)
                out = CACHE / f"{key}.structure.json"
                if out.is_file() and not body.get("force"):
                    return self.send_json({"cached": True, "result": json.loads(out.read_text(encoding="utf-8"))})
                jid = run_job(f"Analyzing {Path(path).name}",
                              [PYTHON, "-I", str(ROOT / "analyze_structure.py"), path, "-n", str(n), "-o", str(out)],
                              out)
                return self.send_json({"jobId": jid})

            if p == "/api/channels":
                path = body.get("path")
                method = body.get("method", "bands")
                if not path or not Path(path).is_file():
                    return self.send_json({"error": "audio file not found", "path": path}, 400)
                key = cache_key(path, "channels", method)
                out = CACHE / f"{key}.channels.json"
                if out.is_file() and not body.get("force"):
                    return self.send_json({"cached": True, "cacheKey": key,
                                           "result": json.loads(out.read_text(encoding="utf-8"))})
                jid = run_job(f"Channel analysis ({method})",
                              [PYTHON, "-I", str(ROOT / "analyze_channels.py"), path, "--method", method, "-o", str(out)],
                              out)
                return self.send_json({"jobId": jid, "cacheKey": key})

            if p == "/api/brief":
                # the direction brief, saved beside the projects so it is easy to hand over
                name = re.sub(r"[^\w .()-]+", "_", str(body.get("name") or "brief")).strip() or "brief"
                dest = PROJECTS / f"{name}.brief.txt"
                dest.write_text(str(body.get("text") or ""), encoding="utf-8")
                return self.send_json({"path": str(dest)})

            if p == "/api/stems":
                mix = body.get("path")
                stems = body.get("stems") or []
                if not mix or not Path(mix).is_file():
                    return self.send_json({"error": "audio file not found", "path": mix}, 400)
                if not stems:
                    return self.send_json({"error": "no stems given"}, 400)
                for st in stems:
                    if not Path(st.get("path", "")).is_file():
                        return self.send_json({"error": "stem not found", "path": st.get("path")}, 400)
                key = cache_key(mix, "stems", json.dumps(
                    sorted((st["id"], st["path"]) for st in stems)))
                out = CACHE / f"{key}.stems.json"
                if out.is_file() and not body.get("force"):
                    return self.send_json({"cached": True, "cacheKey": key,
                                           "result": json.loads(out.read_text(encoding="utf-8"))})
                cmd = [PYTHON, "-I", str(ROOT / "analyze_stems.py"), mix]
                for st in stems:
                    cmd += ["--stem", f"{st['id']}={st['path']}"]
                cmd += ["-o", str(out)]
                jid = run_job(f"Stem analysis ({len(stems)} stems)", cmd, out)
                return self.send_json({"jobId": jid, "cacheKey": key})

            if p == "/api/similar":
                path = body.get("path")
                marks = body.get("marks") or []
                if not path or not Path(path).is_file():
                    return self.send_json({"error": "audio file not found", "path": path}, 400)
                if not marks:
                    return self.send_json({"error": "no marked points to learn from"}, 400)
                key = cache_key(path, "similar", json.dumps(marks, sort_keys=True),
                                body.get("pre"), body.get("post"), body.get("threshold"))
                out = CACHE / f"{key}.similar.json"
                marks_file = CACHE / f"{key}.marks.json"
                marks_file.write_text(json.dumps({
                    "marks": marks,
                    "pre": body.get("pre", 0.25), "post": body.get("post", 0.9),
                    "threshold": body.get("threshold", 0.86),
                    "minGapSec": body.get("minGapSec", 1.2),
                }, ensure_ascii=False), encoding="utf-8")
                if out.is_file() and not body.get("force"):
                    return self.send_json({"cached": True, "result": json.loads(out.read_text(encoding="utf-8"))})
                jid = run_job("Looking for more places like these",
                              [PYTHON, "-I", str(ROOT / "analyze_similar.py"), path,
                               "--marks", str(marks_file), "-o", str(out)],
                              out)
                return self.send_json({"jobId": jid})

            if p == "/api/export/begin":
                job = safe_name(body.get("job") or "frames")
                d = FRAMES / job
                # the stills are a by-product: a song's worth is gigabytes, so the
                # last export's folder goes when the next one starts
                if FRAMES.exists():
                    for old in FRAMES.iterdir():
                        if old.is_dir():
                            shutil.rmtree(old, ignore_errors=True)
                d.mkdir(parents=True, exist_ok=True)
                return self.send_json({"ok": True, "job": job, "dir": str(d)})

            if p == "/api/export/encode":
                ff = shutil.which("ffmpeg")
                if not ff:
                    return self.send_json({"error": "ffmpeg is not on PATH"}, 400)
                job = safe_name(body.get("job") or "frames")
                d = FRAMES / job
                n = len(list(d.glob("f*.jpg")))
                if not n:
                    return self.send_json({"error": "no frames were written"}, 400)
                fps = float(body.get("fps") or 30)
                VIDEOS.mkdir(exist_ok=True)
                out = VIDEOS / f"{safe_name(body.get('name') or job)}.mp4"
                cmd = [ff, "-y", "-framerate", f"{fps:g}", "-start_number", "0",
                       "-i", str(d / "f%06d.jpg")]
                audio, start = body.get("audio"), float(body.get("startSec") or 0)
                has_audio = bool(audio) and Path(audio).is_file()
                if has_audio:
                    cmd += ["-ss", f"{start:.3f}", "-i", str(audio),
                            "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-b:a", "192k"]
                cmd += ["-c:v", "libx264", "-crf", "18", "-preset", "medium",
                        "-pix_fmt", "yuv420p"]
                if has_audio:
                    cmd += ["-shortest"]
                cmd += [str(out)]
                jid = run_job(f"Encoding {out.name} ({n} frames)", cmd)
                return self.send_json({"jobId": jid, "path": str(out),
                                       "frames": n, "audio": has_audio})

            if p == "/api/project":
                d = dict(body)
                pid = safe_name(d.get("id") or d.get("name") or "project")
                d["id"] = pid
                d["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")
                d.pop("channels", None)          # kept in cache/, not in the project file
                (PROJECTS / f"{pid}.json").write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
                return self.send_json({"ok": True, "id": pid, "updatedAt": d["updatedAt"]})

            return self.send_json({"error": "unknown endpoint", "path": p}, 404)
        except Exception as e:  # noqa: BLE001
            return self.send_json({"error": repr(e)}, 500)

    def export_frame(self, q):
        job = safe_name((q.get("job") or ["frames"])[0])
        n = int((q.get("n") or ["0"])[0])
        length = int(self.headers.get("Content-Length") or 0)
        data = self.rfile.read(length) if length else b""
        if not data:
            return self.send_json({"error": "empty frame"}, 400)
        d = FRAMES / job
        d.mkdir(parents=True, exist_ok=True)
        (d / f"f{n:06d}.jpg").write_bytes(data)
        return self.send_json({"ok": True, "n": n})

    def do_DELETE(self):
        p = unquote(urlparse(self.path).path)
        if p.startswith("/api/project/"):
            f = PROJECTS / f"{safe_name(p.rsplit('/', 1)[-1])}.json"
            if f.is_file():
                f.unlink()
                return self.send_json({"ok": True})
            return self.send_json({"error": "no such project"}, 404)
        return self.send_json({"error": "unknown endpoint"}, 404)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=4411)
    args = ap.parse_args()
    print(f"Section Splitter on http://localhost:{args.port}")
    print(f"Analysis python: {PYTHON}")
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
