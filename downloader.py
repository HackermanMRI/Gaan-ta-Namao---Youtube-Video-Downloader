from pytubefix import YouTube
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from urllib.parse import urlparse

VIDEO_FORMATS = ('mp4', 'mov', 'avi', 'mkv')
AUDIO_FORMATS = ('mp3', 'wav', 'm4a', 'aac')

# Hosts accepted by validate_youtube_url (www/m/music subdomains and youtu.be short links).
ALLOWED_HOSTS = {'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'}

# Windows refuses these as file names, with or without an extension.
WINDOWS_RESERVED_NAMES = {'CON', 'PRN', 'AUX', 'NUL'} | {f'COM{i}' for i in range(1, 10)} | {f'LPT{i}' for i in range(1, 10)}
MAX_TITLE_LENGTH = 150
# Longest full path a saved file may get. Windows' MAX_PATH is 260 including the
# terminating null; a little headroom keeps clear of off-by-one surprises.
MAX_FULL_PATH_LENGTH = 250
# Room kept for the " (n)" that _get_unique_filename may add.
DUPLICATE_SUFFIX_RESERVE = ' (9999)'
# A title is never cut shorter than this, even in a very deep folder.
MIN_TITLE_LENGTH = 8

# CREATE_NO_WINDOW only exists on Windows; 0 keeps the code runnable elsewhere during development.
_CREATE_NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


class DownloadCancelled(Exception):
    """Raised when the user cancels a running download or conversion."""


def find_ffmpeg():
    """
    Returns the absolute path of the ffmpeg executable to use, or None.

    Order: the copy bundled by PyInstaller (sys._MEIPASS), then one next to this
    file (running from source), then PATH. Using an absolute path for the bundled
    copy means Windows never picks up some other ffmpeg.exe from its search path.
    """
    exe_name = 'ffmpeg.exe' if os.name == 'nt' else 'ffmpeg'
    candidates = []
    bundle_dir = getattr(sys, '_MEIPASS', None)
    if bundle_dir:
        candidates.append(os.path.join(bundle_dir, exe_name))
    candidates.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), exe_name))
    for candidate in candidates:
        if os.path.isfile(candidate):
            return candidate
    return shutil.which('ffmpeg')


def validate_youtube_url(url):
    """Returns the cleaned URL if it points at YouTube, otherwise raises ValueError."""
    url = (url or '').strip()
    parsed = urlparse(url)
    host = (parsed.hostname or '').lower()
    if parsed.scheme not in ('http', 'https') or host not in ALLOWED_HOSTS:
        raise ValueError("Please enter a valid YouTube link (https://www.youtube.com/... or https://youtu.be/...).")
    return url


def sanitize_filename(name):
    """Turns a video title into a safe Windows file name (without extension)."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '', name or '')
    name = re.sub(r'\s+', ' ', name).strip()
    return _finish_name(name, MAX_TITLE_LENGTH)


def _finish_name(name, max_length):
    """Cuts a cleaned name to max_length and keeps it valid on Windows."""
    name = name[:max_length].rstrip(' .')
    if not name:
        name = 'video'
    if name.split('.')[0].upper() in WINDOWS_RESERVED_NAMES:
        name = f'_{name}'
    return name


def fit_title_to_path(title, folder, extension):
    """
    Shortens a sanitized title so folder\\title (n).extension stays under the Windows
    MAX_PATH limit (260 characters including the terminator). Without this, a long
    title in a deep folder fails at the very end, after the download and conversion.
    """
    reserve = len(os.path.abspath(folder)) + 1 + len(extension) + 1 + len(DUPLICATE_SUFFIX_RESERVE)
    budget = max(MIN_TITLE_LENGTH, MAX_FULL_PATH_LENGTH - reserve)
    return _finish_name(title, budget) if len(title) > budget else title


def _parse_kbps(bitrate):
    """'128kbps' -> 128, anything else -> None."""
    match = re.fullmatch(r'(\d+)\s*kbps', str(bitrate or '').strip().lower())
    return int(match.group(1)) if match else None


class YouTubeDownloader:
    """
    Handles the logic for downloading and converting video and audio from YouTube.

    progress_callback(percent) receives 0-100 while downloading, or None while
    ffmpeg is working (the length of that step is unknown).
    status_callback(text) receives short human-readable status messages.
    Both are called from the worker thread.
    """
    def __init__(self, progress_callback=None, status_callback=None):
        self.yt = None
        self.progress_callback = progress_callback
        self.status_callback = status_callback
        self._cancel_event = threading.Event()
        self._process = None
        self._process_lock = threading.Lock()

    # --- Callbacks and cancellation ---

    def _report_progress(self, percent):
        if self.progress_callback:
            self.progress_callback(percent)

    def _report_status(self, text):
        if self.status_callback:
            self.status_callback(text)

    def _on_progress(self, stream, chunk, bytes_remaining):
        # pytubefix calls this for every chunk; raising here aborts stream.download().
        self._check_cancelled()
        total_size = stream.filesize
        if total_size:
            percent = (total_size - bytes_remaining) / total_size * 100
            self._report_progress(max(0.0, min(100.0, percent)))

    def _check_cancelled(self):
        if self._cancel_event.is_set():
            raise DownloadCancelled("Download cancelled.")

    def reset_cancel(self):
        """
        Clears an earlier cancel. Call it before handing a download to a worker thread,
        not inside the worker: a cancel() sent in between would otherwise be lost.
        """
        self._cancel_event.clear()

    def cancel(self):
        """Stops the current download or ffmpeg run. Safe to call from the UI thread."""
        self._cancel_event.set()
        with self._process_lock:
            if self._process is not None and self._process.poll() is None:
                self._process.terminate()

    # --- Video information ---

    def get_video_info(self, url):
        url = validate_youtube_url(url)
        # Work on a local object and only replace self.yt once everything succeeded, so a
        # link that fails to load leaves the previously checked video downloadable.
        yt = YouTube(url, on_progress_callback=self._on_progress)

        # --- Get Available Video Resolutions ---
        video_streams = yt.streams.filter(file_extension='mp4').order_by('resolution').desc()
        resolutions = sorted(list(set([s.resolution for s in video_streams if s.resolution])), key=lambda x: int(x.replace('p', '')), reverse=True)

        # --- Get Available Audio Bitrates ---
        audio_streams = yt.streams.filter(only_audio=True, file_extension='mp4').order_by('abr').desc()
        bitrates = sorted(list(set([s.abr for s in audio_streams if s.abr])), key=lambda x: int(x.replace('kbps', '')), reverse=True)

        if not resolutions and not bitrates:
            raise ConnectionError("No downloadable streams found for this video.")

        # Author and length are extras for the UI; a failure here must not block the download.
        try:
            author = yt.author or ''
        except Exception:
            author = ''
        try:
            length = int(yt.length or 0)
        except Exception:
            length = 0

        info = {
            'title': yt.title,
            'author': author,
            'length_seconds': length,
            'thumbnail_url': yt.thumbnail_url,
            'video_resolutions': resolutions,
            'audio_bitrates': bitrates
        }
        self.yt = yt
        return info

    # --- Stream selection ---

    def _pick_video_stream(self, resolution):
        """Returns (stream, is_progressive). 'Default' or None means the best available."""
        res_filter = {} if resolution in (None, 'Default') else {'res': resolution}

        progressive = self.yt.streams.filter(file_extension='mp4', progressive=True, **res_filter).order_by('resolution').desc()
        adaptive = self.yt.streams.filter(file_extension='mp4', adaptive=True, only_video=True, **res_filter).order_by('resolution').desc()

        if res_filter and progressive.first():
            return progressive.first(), True

        # Prefer H.264 (avc1): every container and player supports it, so it can be copied without re-encoding.
        best_res = adaptive.first().resolution if adaptive.first() else None
        same_res = [s for s in adaptive if s.resolution == best_res]
        h264 = next((s for s in same_res if (s.video_codec or '').startswith('avc1')), None)
        stream = h264 or (same_res[0] if same_res else None)
        if stream:
            return stream, False
        if progressive.first():
            return progressive.first(), True
        raise ValueError(f"No video stream found for resolution: {resolution}")

    def _pick_audio_stream(self, bitrate=None):
        abr_filter = {} if bitrate in (None, 'Default') else {'abr': bitrate}
        stream = self.yt.streams.filter(only_audio=True, file_extension='mp4', **abr_filter).order_by('abr').desc().first()
        if not stream:
            raise ValueError(f"No audio stream found for bitrate: {bitrate}")
        return stream

    # --- Downloads ---

    def download_video(self, save_path, resolution, video_format='mp4'):
        video_format = video_format.lower()
        if video_format not in VIDEO_FORMATS:
            raise ValueError(f"Unsupported video format: {video_format}")
        self._require_info()
        # The caller resets cancellation (reset_cancel) before starting this; a cancel
        # that already arrived is honoured here instead of being cleared.
        self._check_cancelled()

        video_stream, is_progressive = self._pick_video_stream(resolution)
        title = sanitize_filename(self.yt.title)

        work_dir = self._make_work_dir(save_path)
        try:
            self._report_status("Downloading video...")
            video_file = video_stream.download(output_path=work_dir, filename='video.mp4', skip_existing=False)
            self._check_cancelled()

            if is_progressive:
                if video_format == 'mp4':
                    result_file = video_file
                else:
                    result_file = os.path.join(work_dir, f'output.{video_format}')
                    args = ['-i', video_file, '-map', '0:v:0', '-map', '0:a:0?']
                    args += self._video_codec_args(video_format, video_stream.video_codec)
                    self._run_ffmpeg(args + [result_file])
            else:
                audio_stream = self._pick_audio_stream()
                self._report_status("Downloading audio track...")
                audio_file = audio_stream.download(output_path=work_dir, filename='audio.mp4', skip_existing=False)
                self._check_cancelled()

                result_file = os.path.join(work_dir, f'output.{video_format}')
                args = ['-i', video_file, '-i', audio_file, '-map', '0:v:0', '-map', '1:a:0']
                args += self._video_codec_args(video_format, video_stream.video_codec)
                if video_format == 'mp4':
                    args += ['-movflags', '+faststart']
                self._run_ffmpeg(args + [result_file])

            return self._move_to_destination(result_file, save_path, title, video_format)
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    def download_audio(self, save_path, bitrate, audio_format='mp3'):
        audio_format = audio_format.lower()
        if audio_format not in AUDIO_FORMATS:
            raise ValueError(f"Unsupported audio format: {audio_format}")
        self._require_info()
        self._check_cancelled()  # see download_video

        audio_stream = self._pick_audio_stream(bitrate)
        title = sanitize_filename(self.yt.title)

        work_dir = self._make_work_dir(save_path)
        try:
            self._report_status("Downloading audio...")
            temp_file = audio_stream.download(output_path=work_dir, filename='audio.mp4', skip_existing=False)
            self._check_cancelled()

            result_file = os.path.join(work_dir, f'output.{audio_format}')
            args = ['-i', temp_file, '-vn'] + self._audio_codec_args(audio_format, audio_stream.abr)
            self._run_ffmpeg(args + [result_file])

            return self._move_to_destination(result_file, save_path, title, audio_format)
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    # --- Helpers ---

    def _require_info(self):
        if self.yt is None:
            raise RuntimeError("Check a video link first.")

    @staticmethod
    def _video_codec_args(container, video_codec):
        """
        ffmpeg codec arguments for writing the given container.

        The source video is H.264 or AV1 and the audio is AAC. MP4 and MKV can hold
        both as-is; MOV and AVI are only reliable with H.264, so anything else is
        re-encoded. AVI gets MP3 audio, which old players handle better than AAC.
        """
        is_h264 = (video_codec or '').startswith('avc1')
        if container in ('mp4', 'mkv') or is_h264:
            video_args = ['-c:v', 'copy']
        else:
            video_args = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']
        if container == 'avi':
            audio_args = ['-c:a', 'libmp3lame', '-b:a', '192k']
        else:
            audio_args = ['-c:a', 'copy']
        return video_args + audio_args

    @staticmethod
    def _audio_codec_args(audio_format, bitrate):
        """
        ffmpeg arguments for the audio conversion. The source is AAC, so M4A and
        AAC are copied untouched (the chosen bitrate already picked the stream);
        MP3 is encoded at the chosen bitrate; WAV is uncompressed PCM.
        """
        if audio_format in ('m4a', 'aac'):
            return ['-c:a', 'copy']
        if audio_format == 'wav':
            return ['-c:a', 'pcm_s16le']
        kbps = _parse_kbps(bitrate) or 192
        kbps = max(32, min(320, kbps))  # range libmp3lame accepts
        return ['-c:a', 'libmp3lame', '-b:a', f'{kbps}k']

    @staticmethod
    def _make_work_dir(save_path):
        """
        A private folder inside the destination for partial files. Being on the
        same drive makes the final move instant, and nothing the user already has
        in that folder can be overwritten or mistaken for a finished download.
        """
        if not os.path.isdir(save_path):
            raise ValueError(f"Folder does not exist: {save_path}")
        return tempfile.mkdtemp(prefix='.gaan_ta_namao_', dir=save_path)

    @staticmethod
    def _get_unique_filename(file_path):
        """
        Checks if a file exists and returns a unique name by appending (1), (2), etc.
        """
        if not os.path.exists(file_path):
            return file_path

        directory, filename = os.path.split(file_path)
        name, extension = os.path.splitext(filename)

        counter = 1
        while True:
            new_path = os.path.join(directory, f"{name} ({counter}){extension}")
            if not os.path.exists(new_path):
                return new_path
            counter += 1

    def _move_to_destination(self, source_file, save_path, title, extension):
        title = fit_title_to_path(title, save_path, extension)
        final_path = self._get_unique_filename(os.path.join(save_path, f"{title}.{extension}"))
        os.replace(source_file, final_path)
        return final_path

    def _run_ffmpeg(self, args):
        """Runs ffmpeg with the given arguments; supports cancel(). Raises on failure."""
        ffmpeg_path = find_ffmpeg()
        if not ffmpeg_path:
            raise RuntimeError("ffmpeg was not found. Reinstall the app, or install ffmpeg and add it to PATH.")

        command = [ffmpeg_path, '-hide_banner', '-nostdin', '-loglevel', 'error', '-y'] + args
        self._report_status("Converting with ffmpeg...")
        self._report_progress(None)

        with self._process_lock:
            self._check_cancelled()
            self._process = subprocess.Popen(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                creationflags=_CREATE_NO_WINDOW,
            )
        try:
            _, stderr = self._process.communicate()
            return_code = self._process.returncode
        finally:
            with self._process_lock:
                self._process = None

        self._check_cancelled()
        if return_code != 0:
            lines = stderr.decode('utf-8', errors='replace').strip().splitlines()
            detail = lines[-1] if lines else f"exit code {return_code}"
            raise RuntimeError(f"ffmpeg failed: {detail}")
