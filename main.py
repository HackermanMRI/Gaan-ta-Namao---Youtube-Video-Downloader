"""
Gaan ta Namao: desktop entry point.

The window is a pywebview (Edge WebView2 on Windows) page in web/. This module is
the bridge between that page and YouTubeDownloader:

- The page calls the public methods of Api (window.pywebview.api.*). pywebview runs
  each call on its own worker thread and returns the result as a JS promise.
- Progress and status flow the other way as events, pushed with evaluate_js into
  window.gtn.emit(event) in web/app.js.

Everything the page sends is treated as untrusted input and checked here, because
the page is the system boundary of the Python side.
"""
import base64
import json
import os
import subprocess
import sys
import threading
import time
from urllib.parse import urlparse

import requests
import webview

from downloader import (
    AUDIO_FORMATS,
    VIDEO_FORMATS,
    DownloadCancelled,
    YouTubeDownloader,
    validate_youtube_url,
)

APP_NAME = "Gaan ta Namao"
APP_VERSION = "3.2"

# Thumbnail download limits: never hang the worker thread or read an unbounded response.
THUMBNAIL_TIMEOUT_SECONDS = 10
THUMBNAIL_MAX_BYTES = 5 * 1024 * 1024
THUMBNAIL_TYPES = {"image/jpeg", "image/png", "image/webp"}

# Progress events are throttled so a fast download does not flood the page.
PROGRESS_EVENT_INTERVAL_SECONDS = 0.05

MAX_URL_LENGTH = 2048


def resource_path(*parts):
    """Path of a bundled file, both from source and inside the PyInstaller exe."""
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, *parts)


def settings_path():
    base = os.environ.get("APPDATA") or os.path.join(os.path.expanduser("~"), ".config")
    return os.path.join(base, APP_NAME, "settings.json")


def default_download_dir():
    downloads = os.path.join(os.path.expanduser("~"), "Downloads")
    return downloads if os.path.isdir(downloads) else os.path.expanduser("~")


class Settings:
    """Small JSON settings file. A missing or broken file falls back to defaults."""

    DEFAULTS = {"folder": "", "reduce_motion": False, "reduce_transparency": False}

    def __init__(self, path):
        self._path = path
        self._lock = threading.Lock()
        self._data = dict(self.DEFAULTS)
        try:
            with open(path, "r", encoding="utf-8") as f:
                stored = json.load(f)
            if isinstance(stored, dict):
                for key, default in self.DEFAULTS.items():
                    if isinstance(stored.get(key), type(default)):
                        self._data[key] = stored[key]
        except (OSError, ValueError):
            pass

    def get(self, key):
        with self._lock:
            return self._data[key]

    def update(self, **values):
        # The write stays under the lock: pywebview runs each page call on its own thread,
        # and two overlapping saves would share the .tmp file or let an older snapshot win.
        with self._lock:
            self._data.update(values)
            try:
                os.makedirs(os.path.dirname(self._path), exist_ok=True)
                tmp = self._path + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(self._data, f, indent=2)
                os.replace(tmp, self._path)
            except OSError as e:
                print(f"Could not save settings: {e}")


def fetch_thumbnail_data_url(url):
    """
    Downloads the thumbnail in Python and hands it to the page as a data: URL, so the
    page never loads remote content and its CSP can forbid all network access.
    Returns None on any failure; a missing thumbnail must not block a download.
    """
    try:
        parsed = urlparse(url or "")
        host = (parsed.hostname or "").lower()
        if parsed.scheme != "https" or not (host == "ytimg.com" or host.endswith(".ytimg.com")):
            return None
        # No redirects: the host check above only covers this first URL.
        with requests.get(url, stream=True, timeout=THUMBNAIL_TIMEOUT_SECONDS, allow_redirects=False) as response:
            if response.is_redirect or response.status_code != 200:
                return None
            content_type = response.headers.get("Content-Type", "").split(";")[0].strip().lower()
            if content_type not in THUMBNAIL_TYPES:
                return None
            data = bytearray()
            for chunk in response.iter_content(chunk_size=64 * 1024):
                data.extend(chunk)
                if len(data) > THUMBNAIL_MAX_BYTES:
                    return None
        return f"data:{content_type};base64,{base64.b64encode(bytes(data)).decode('ascii')}"
    except Exception as e:
        print(f"Could not load thumbnail: {e}")
        return None


class Api:
    """Methods the page may call. Names starting with _ are not exposed by pywebview."""

    def __init__(self, settings):
        self._settings = settings
        self._window = None
        self._downloader = YouTubeDownloader(self._on_progress, self._on_status)
        self._lock = threading.Lock()
        self._busy = None  # None, 'fetch' or 'download'
        self._info = None
        self._last_output = None
        self._last_progress_sent = 0.0
        self._worker = None

    def _attach(self, window):
        self._window = window

    def _shutdown(self, timeout=10):
        """
        Called once the window has closed. Stops a running download and waits for its
        worker, so ffmpeg is terminated and the partial-file folder is deleted before
        the process exits (daemon threads are killed without running their cleanup).
        """
        self._window = None  # the page is gone; drop events instead of calling into it
        worker = self._worker
        if worker is not None and worker.is_alive():
            self._downloader.cancel()
            worker.join(timeout)

    # --- Events to the page ---

    def _emit(self, event):
        if self._window is None:
            return
        # json.dumps escapes quotes, backslashes and U+2028/9 (ensure_ascii), so the
        # payload is always a plain JS literal and can never break out of the call.
        payload = json.dumps(event)
        try:
            self._window.evaluate_js(f"window.gtn && window.gtn.emit({payload})")
        except Exception as e:
            print(f"Could not send event to the page: {e}")

    def _on_progress(self, percent):
        now = time.monotonic()
        if percent is not None and percent < 100 and now - self._last_progress_sent < PROGRESS_EVENT_INTERVAL_SECONDS:
            return
        self._last_progress_sent = now
        self._emit({"type": "progress", "value": None if percent is None else round(float(percent), 2)})

    def _on_status(self, text):
        self._emit({"type": "status", "text": str(text)})

    def _claim(self, task):
        with self._lock:
            if self._busy is not None:
                return False
            self._busy = task
            return True

    def _release(self):
        with self._lock:
            self._busy = None

    # --- Exposed to the page ---

    def get_state(self):
        folder = self._settings.get("folder")
        if not folder or not os.path.isdir(folder):
            folder = default_download_dir()
        return {
            "version": APP_VERSION,
            "folder": folder,
            "reduce_motion": self._settings.get("reduce_motion"),
            "reduce_transparency": self._settings.get("reduce_transparency"),
        }

    def set_preferences(self, reduce_motion, reduce_transparency):
        self._settings.update(reduce_motion=bool(reduce_motion), reduce_transparency=bool(reduce_transparency))
        return {"ok": True}

    def fetch_info(self, url):
        if not isinstance(url, str):
            return {"ok": False, "error": "Please enter a YouTube link."}
        if len(url) > MAX_URL_LENGTH:
            return {"ok": False, "error": "That link is too long to be a YouTube link."}
        try:
            url = validate_youtube_url(url)
        except ValueError as e:
            return {"ok": False, "error": str(e)}
        if not self._claim("fetch"):
            return {"ok": False, "error": "Please wait for the current task to finish."}
        try:
            info = self._downloader.get_video_info(url)
            self._info = info
            return {
                "ok": True,
                "title": info.get("title") or "Untitled video",
                "author": info.get("author") or "",
                "length_seconds": info.get("length_seconds") or 0,
                "thumbnail": fetch_thumbnail_data_url(info.get("thumbnail_url")),
                "resolutions": info.get("video_resolutions", []),
                "bitrates": info.get("audio_bitrates", []),
            }
        except Exception as e:
            # Keep self._info: the page goes on showing the previous video, and the
            # downloader keeps that video too (get_video_info only replaces it on success).
            return {"ok": False, "error": f"Could not read that video: {e}"}
        finally:
            self._release()

    def choose_folder(self):
        if self._window is None:
            return {"ok": False}
        current = self.get_state()["folder"]
        result = self._window.create_file_dialog(webview.FileDialog.FOLDER, directory=current)
        if not result:
            return {"ok": False}
        folder = result[0] if isinstance(result, (list, tuple)) else result
        if not os.path.isdir(folder):
            return {"ok": False}
        self._settings.update(folder=folder)
        return {"ok": True, "folder": folder}

    def start_download(self, kind, file_format, quality):
        info = self._info
        if info is None:
            return {"ok": False, "error": "Check a video link first."}
        if kind == "video":
            allowed_formats, allowed_qualities = VIDEO_FORMATS, info.get("video_resolutions", [])
        elif kind == "audio":
            allowed_formats, allowed_qualities = AUDIO_FORMATS, info.get("audio_bitrates", [])
        else:
            return {"ok": False, "error": "Choose Video or Audio."}
        if file_format not in allowed_formats:
            return {"ok": False, "error": "Choose a file format."}
        if quality != "Default" and quality not in allowed_qualities:
            return {"ok": False, "error": "Choose a quality."}
        folder = self.get_state()["folder"]
        if not self._claim("download"):
            return {"ok": False, "error": "Please wait for the current task to finish."}
        self._last_output = None
        # Reset before the thread starts: from here on the page may send cancel(), and
        # a reset inside the worker could wipe out a cancel that arrived first.
        self._downloader.reset_cancel()
        self._worker = threading.Thread(
            target=self._download_worker, args=(kind, folder, file_format, quality), daemon=True
        )
        self._worker.start()
        return {"ok": True}

    def cancel(self):
        self._downloader.cancel()
        return {"ok": True}

    def reveal_output(self):
        """Opens Explorer with the last finished file selected. Takes no path from the page."""
        path = self._last_output
        if not path or not os.path.isfile(path):
            return {"ok": False}
        try:
            if os.name == "nt":
                subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
            else:
                subprocess.Popen(["xdg-open", os.path.dirname(path)])
            return {"ok": True}
        except OSError:
            return {"ok": False}

    # --- Worker ---

    def _download_worker(self, kind, folder, file_format, quality):
        try:
            self._emit({"type": "progress", "value": 0})
            if kind == "video":
                output = self._downloader.download_video(folder, video_format=file_format, resolution=quality)
            else:
                output = self._downloader.download_audio(folder, audio_format=file_format, bitrate=quality)
            self._last_output = output
            self._emit({"type": "done", "file": os.path.basename(output), "folder": os.path.dirname(output)})
        except DownloadCancelled:
            self._emit({"type": "cancelled"})
        except Exception as e:
            self._emit({"type": "error", "text": f"Download failed: {e}"})
        finally:
            self._release()


# Registry key of the Evergreen WebView2 Runtime (documented by Microsoft for "is it installed" checks).
WEBVIEW2_CLIENT_KEY = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
WEBVIEW2_DOWNLOAD_URL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"


def webview2_installed():
    """True if the Edge WebView2 Runtime is installed. Always True outside Windows."""
    if os.name != "nt":
        return True
    import winreg

    locations = [
        (winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\" + WEBVIEW2_CLIENT_KEY),
        (winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\" + WEBVIEW2_CLIENT_KEY),
        (winreg.HKEY_CURRENT_USER, "SOFTWARE\\" + WEBVIEW2_CLIENT_KEY),
    ]
    for root, path in locations:
        try:
            with winreg.OpenKey(root, path) as key:
                version, _ = winreg.QueryValueEx(key, "pv")
            if version and version != "0.0.0.0":
                return True
        except OSError:
            continue
    return False


def main():
    # Without WebView2, pywebview silently falls back to the old IE engine, which cannot
    # render this UI. Explain what to install instead of showing a broken window.
    if not webview2_installed():
        import ctypes
        import webbrowser

        answer = ctypes.windll.user32.MessageBoxW(
            None,
            f"{APP_NAME} needs the Microsoft Edge WebView2 Runtime, which is missing on this PC.\n\n"
            "Open the Microsoft download page now?",
            APP_NAME,
            0x04 | 0x10,  # MB_YESNO | MB_ICONERROR
        )
        if answer == 6:  # IDYES
            webbrowser.open(WEBVIEW2_DOWNLOAD_URL)
        return

    api = Api(Settings(settings_path()))
    window = webview.create_window(
        APP_NAME,
        url=resource_path("web", "index.html"),
        js_api=api,
        width=1040,
        height=720,
        min_size=(860, 620),
        background_color="#0B0B14",
        text_select=False,
    )
    api._attach(window)
    debug = bool(os.environ.get("GTN_DEBUG"))
    try:
        webview.start(gui="edgechromium" if os.name == "nt" else None, debug=debug)
    finally:
        api._shutdown()


if __name__ == "__main__":
    main()
