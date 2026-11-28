"""
Tests for downloader.py that need no network: pytubefix's YouTube class is replaced
with a fake.

Run from the repository root:  python -m unittest discover tests
"""
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import downloader  # noqa: E402
from downloader import DownloadCancelled, YouTubeDownloader, fit_title_to_path  # noqa: E402


class GetVideoInfoTests(unittest.TestCase):
    def test_failed_link_keeps_the_previous_video(self):
        d = YouTubeDownloader()
        previous = object()
        d.yt = previous
        broken = mock.MagicMock()
        broken.streams.filter.side_effect = RuntimeError("Video unavailable")
        with mock.patch.object(downloader, "YouTube", return_value=broken):
            with self.assertRaises(RuntimeError):
                d.get_video_info("https://youtu.be/private")
        self.assertIs(d.yt, previous)


class CancelTests(unittest.TestCase):
    def test_cancel_before_the_download_starts_is_honoured(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = YouTubeDownloader()
            d.yt = mock.MagicMock()
            d.reset_cancel()
            d.cancel()
            with self.assertRaises(DownloadCancelled):
                d.download_audio(tmp, "Default", "mp3")
            with self.assertRaises(DownloadCancelled):
                d.download_video(tmp, "Default", "mp4")
            d.yt.streams.filter.assert_not_called()
            self.assertEqual(os.listdir(tmp), [])

    def test_reset_cancel_clears_an_earlier_cancel(self):
        d = YouTubeDownloader()
        d.cancel()
        d.reset_cancel()
        d._check_cancelled()  # must not raise


class FitTitleTests(unittest.TestCase):
    def test_short_paths_are_unchanged(self):
        self.assertEqual(fit_title_to_path("Song", "C:\\Music", "mp3"), "Song")

    def test_long_title_in_deep_folder_fits_max_path(self):
        folder = "C:\\" + "\\".join(["deep folder name"] * 8)  # about 140 characters
        title = "A" * 150
        fitted = fit_title_to_path(title, folder, "mp4")
        full = os.path.join(os.path.abspath(folder), f"{fitted} (9999).mp4")
        self.assertLessEqual(len(full), downloader.MAX_FULL_PATH_LENGTH)
        self.assertTrue(title.startswith(fitted))

    def test_cut_title_stays_a_valid_windows_name(self):
        folder = "C:\\" + "x" * 200
        fitted = fit_title_to_path("Hello world. " + "b" * 100, folder, "mp3")
        self.assertGreaterEqual(len(fitted), downloader.MIN_TITLE_LENGTH)
        self.assertFalse(fitted.endswith((" ", ".")))


if __name__ == "__main__":
    unittest.main()
