"""
Tests for the page <-> Python bridge in main.py. No window or network is used:
the downloader and the pywebview window are replaced with small fakes.

Run from the repository root:  python -m unittest discover tests
"""
import json
import os
import sys
import tempfile
import threading
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import main  # noqa: E402
from downloader import DownloadCancelled  # noqa: E402

INFO = {
    "title": "Song",
    "author": "Artist",
    "length_seconds": 200,
    "thumbnail_url": "https://i.ytimg.com/vi/x/hq.jpg",
    "video_resolutions": ["1080p", "720p"],
    "audio_bitrates": ["160kbps", "128kbps"],
}


class FakeWindow:
    def __init__(self):
        self.scripts = []

    def evaluate_js(self, script):
        self.scripts.append(script)

    def events(self):
        prefix = "window.gtn && window.gtn.emit("
        return [json.loads(s[len(prefix):-1]) for s in self.scripts if s.startswith(prefix)]


class FakeDownloader:
    def __init__(self):
        self.release = threading.Event()
        self.result = None
        self.error = None
        self.info_error = None
        self.calls = []
        self.resets = 0
        self.cancels = 0

    def get_video_info(self, url):
        if self.info_error:
            raise self.info_error
        return dict(INFO)

    def reset_cancel(self):
        self.resets += 1
        if isinstance(self.error, DownloadCancelled):
            self.error = None

    def _wait(self):
        self.release.wait(5)
        if self.error:
            raise self.error
        return self.result

    def download_video(self, save_path, video_format, resolution):
        self.calls.append(("video", save_path, video_format, resolution))
        return self._wait()

    def download_audio(self, save_path, audio_format, bitrate):
        self.calls.append(("audio", save_path, audio_format, bitrate))
        return self._wait()

    def cancel(self):
        self.cancels += 1
        self.error = DownloadCancelled()
        self.release.set()


class ApiTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.settings = main.Settings(os.path.join(self.tmp.name, "settings.json"))
        self.settings.update(folder=self.tmp.name)
        self.api = main.Api(self.settings)
        self.fake = FakeDownloader()
        self.api._downloader = self.fake
        self.window = FakeWindow()
        self.api._attach(self.window)
        patcher = mock.patch.object(main, "fetch_thumbnail_data_url", return_value=None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def fetch(self):
        result = self.api.fetch_info("https://www.youtube.com/watch?v=abc")
        self.assertTrue(result["ok"], result)
        return result

    def wait_idle(self):
        for _ in range(200):
            if self.api._busy is None:
                return
            threading.Event().wait(0.01)
        self.fail("download worker did not finish")


class FetchInfoTests(ApiTestCase):
    def test_returns_display_fields(self):
        result = self.fetch()
        self.assertEqual(result["title"], "Song")
        self.assertEqual(result["resolutions"], ["1080p", "720p"])
        self.assertNotIn("thumbnail_url", result)

    def test_rejects_non_youtube_and_non_string_input(self):
        for bad in ["https://evil.example/watch?v=1", "file:///C:/Windows", 123, None, "https://youtu.be/" + "a" * 3000]:
            result = self.api.fetch_info(bad)
            self.assertFalse(result["ok"], bad)

    def test_non_string_input_is_not_called_too_long(self):
        self.assertNotIn("too long", self.api.fetch_info(None)["error"])
        self.assertIn("too long", self.api.fetch_info("https://youtu.be/" + "a" * 3000)["error"])

    def test_failed_fetch_keeps_previous_video_downloadable(self):
        self.fetch()
        self.fake.info_error = RuntimeError("Video unavailable")
        self.assertFalse(self.api.fetch_info("https://youtu.be/private")["ok"])
        self.assertTrue(self.api.start_download("audio", "mp3", "Default")["ok"])
        self.fake.release.set()
        self.wait_idle()

    def test_refuses_while_downloading(self):
        self.fetch()
        self.assertTrue(self.api.start_download("audio", "mp3", "Default")["ok"])
        self.assertFalse(self.api.fetch_info("https://youtu.be/abc")["ok"])
        self.fake.release.set()
        self.wait_idle()


class StartDownloadTests(ApiTestCase):
    def test_requires_fetched_video(self):
        self.assertFalse(self.api.start_download("video", "mp4", "Default")["ok"])

    def test_rejects_unknown_kind_format_and_quality(self):
        self.fetch()
        self.assertFalse(self.api.start_download("exe", "mp4", "Default")["ok"])
        self.assertFalse(self.api.start_download("video", "mp3", "Default")["ok"])
        self.assertFalse(self.api.start_download("audio", "mp3", "1080p")["ok"])
        self.assertFalse(self.api.start_download("video", "mp4", "../../etc")["ok"])
        self.assertEqual(self.fake.calls, [])

    def test_success_emits_done_and_allows_reveal(self):
        self.fetch()
        out = os.path.join(self.tmp.name, "Song.mp3")
        open(out, "w").close()
        self.fake.result = out
        self.assertTrue(self.api.start_download("audio", "mp3", "128kbps")["ok"])
        self.assertFalse(self.api.start_download("audio", "mp3", "128kbps")["ok"], "second download must wait")
        self.fake.release.set()
        self.wait_idle()
        self.assertEqual(self.fake.calls, [("audio", self.tmp.name, "mp3", "128kbps")])
        self.assertEqual(self.window.events()[-1], {"type": "done", "file": "Song.mp3", "folder": self.tmp.name})
        with mock.patch.object(main.subprocess, "Popen") as popen:
            self.assertTrue(self.api.reveal_output()["ok"])
            popen.assert_called_once()

    def test_cancel_emits_cancelled(self):
        self.fetch()
        self.api.start_download("video", "mkv", "720p")
        self.api.cancel()
        self.wait_idle()
        self.assertEqual(self.window.events()[-1], {"type": "cancelled"})
        self.assertFalse(self.api.reveal_output()["ok"])

    def test_cancel_state_is_reset_before_the_worker_starts(self):
        self.fetch()
        self.fake.cancel()  # a cancel left over from an earlier download
        self.fake.release.clear()
        self.assertTrue(self.api.start_download("audio", "mp3", "Default")["ok"])
        self.assertEqual(self.fake.resets, 1)
        self.fake.result = os.path.join(self.tmp.name, "Song.mp3")
        self.fake.release.set()
        self.wait_idle()
        self.assertEqual(self.window.events()[-1]["type"], "done")

    def test_shutdown_cancels_and_waits_for_running_download(self):
        self.fetch()
        self.api.start_download("video", "mp4", "Default")
        worker = self.api._worker
        self.api._shutdown(timeout=5)
        self.assertEqual(self.fake.cancels, 1)
        self.assertFalse(worker.is_alive())
        self.assertIsNone(self.api._busy)

    def test_shutdown_without_download_does_nothing(self):
        self.api._shutdown(timeout=1)
        self.assertEqual(self.fake.cancels, 0)

    def test_failure_emits_error(self):
        self.fetch()
        self.fake.error = RuntimeError("ffmpeg failed")
        self.api.start_download("video", "mp4", "Default")
        self.fake.release.set()
        self.wait_idle()
        event = self.window.events()[-1]
        self.assertEqual(event["type"], "error")
        self.assertIn("ffmpeg failed", event["text"])


class EventEncodingTests(ApiTestCase):
    def test_hostile_text_stays_a_string_literal(self):
        text = "\"); alert(1); (\"\u2028</script>\\"
        self.api._on_status(text)
        script = self.window.scripts[-1]
        self.assertNotIn("\u2028", script)
        self.assertEqual(self.window.events()[-1], {"type": "status", "text": text})

    def test_progress_is_throttled_but_final_and_unknown_values_pass(self):
        for p in range(0, 50):
            self.api._on_progress(float(p))
        self.api._on_progress(None)
        self.api._on_progress(100.0)
        values = [e["value"] for e in self.window.events() if e["type"] == "progress"]
        self.assertLess(len(values), 10)
        self.assertEqual(values[-2:], [None, 100.0])


class SettingsTests(unittest.TestCase):
    def test_corrupt_or_wrongly_typed_file_falls_back_to_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "settings.json")
            with open(path, "w") as f:
                f.write('{"folder": 5, "reduce_motion": "yes"')
            self.assertEqual(main.Settings(path).get("folder"), "")
            with open(path, "w") as f:
                json.dump({"folder": 5, "reduce_motion": True}, f)
            s = main.Settings(path)
            self.assertEqual(s.get("folder"), "")
            self.assertTrue(s.get("reduce_motion"))

    def test_concurrent_updates_leave_a_valid_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "settings.json")
            s = main.Settings(path)
            threads = [threading.Thread(target=s.update, kwargs={"reduce_motion": i % 2 == 0}) for i in range(20)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            self.assertEqual(main.Settings(path).get("reduce_motion"), s.get("reduce_motion"))
            self.assertFalse(os.path.exists(path + ".tmp"))

    def test_missing_folder_falls_back_to_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = main.Settings(os.path.join(tmp, "settings.json"))
            s.update(folder=os.path.join(tmp, "gone"))
            self.assertEqual(main.Api(s).get_state()["folder"], main.default_download_dir())


class ThumbnailTests(unittest.TestCase):
    def test_only_https_ytimg_hosts_are_fetched(self):
        with mock.patch.object(main.requests, "get") as get:
            for url in ["http://i.ytimg.com/x.jpg", "https://evil.example/x.jpg", "https://ytimg.com.evil.example/x.jpg", None]:
                self.assertIsNone(main.fetch_thumbnail_data_url(url))
            get.assert_not_called()

    def test_redirects_are_not_followed(self):
        response = mock.MagicMock()
        response.is_redirect = True
        response.status_code = 302
        response.headers = {"Content-Type": "image/png"}
        response.iter_content.return_value = [b"png"]
        response.__enter__.return_value = response
        with mock.patch.object(main.requests, "get", return_value=response) as get:
            self.assertIsNone(main.fetch_thumbnail_data_url("https://i.ytimg.com/vi/x/hq.jpg"))
            self.assertIs(get.call_args.kwargs["allow_redirects"], False)

    def test_image_is_returned_as_data_url(self):
        response = mock.MagicMock()
        response.is_redirect = False
        response.status_code = 200
        response.headers = {"Content-Type": "image/jpeg"}
        response.iter_content.return_value = [b"\xff\xd8"]
        response.__enter__.return_value = response
        with mock.patch.object(main.requests, "get", return_value=response):
            self.assertEqual(main.fetch_thumbnail_data_url("https://i.ytimg.com/vi/x/hq.jpg"), "data:image/jpeg;base64,/9g=")


if __name__ == "__main__":
    unittest.main()
