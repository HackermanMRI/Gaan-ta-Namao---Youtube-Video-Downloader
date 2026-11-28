Gaan ta Namao - A Sleek YouTube Downloader
@ Developed by Mrinmoy
CSE, Jagannath University

"Gaan ta Namao" is a sleek and user-friendly desktop application designed to effortlessly download your favorite YouTube content. With a beautiful, custom-themed interface, it allows you to save any YouTube video directly to your computer or convert it into a high-quality MP3 audio file with just a few clicks.
<img width="702" height="578" alt="Screenshot 2025-09-25 064431" src="https://github.com/user-attachments/assets/0d353ebf-a36a-4f69-b19d-2b42aed39cc8" />

Features
Download YouTube Videos: Save videos in MP4 format.

Convert to MP3: Extract and convert the audio from any video into an MP3 file.

Liquid Glass Interface: Floating glass controls with edge refraction over a living aurora backdrop that takes its colours from the video's thumbnail. Follows the Windows light/dark theme.

Fluid Motion: Spring-physics animations, a liquid progress bar, and a celebration burst when a file is saved. "Reduce motion" and "Reduce transparency" switches are in Settings, and the Windows reduce-motion setting is respected.

Dynamic UI: The interface stays clean and compact until a video link is checked, then the search bar glides up and the video details and download options appear. Pasting a YouTube link checks it automatically.

Simple to Use: Just paste a link, choose a format, and download.

Progress Tracking: A visual progress bar shows the real-time status of your download.

Installation
For End-Users
The easiest way to get started is to download the latest installer.

Go to the Releases page of this repository.

Download the Gaan_ta_Namao_Setup.exe file from Drive Link.

Run the installer and follow the on-screen instructions. The application will be added to your Windows Start Menu.

For Developers
If you want to run the application from the source code, follow these steps:

1. Prerequisites:

You must have Python 3.10 or newer installed.

The window uses the Microsoft Edge WebView2 Runtime. It is part of Windows 11 and most up-to-date Windows 10 PCs; if it is missing, the app says so and links to the download.

You must have FFmpeg installed and accessible in your system's PATH. This is crucial for audio conversion.

2. Clone the Repository:

3. Set Up a Virtual Environment:

# Create the environment
python -m venv venv

# Activate the environment (Windows)
.\venv\Scripts\activate

4. Install Dependencies:
The required libraries are listed in requirements.txt.

pip install -r requirements.txt

This installs pywebview (the window), requests and pytubefix.

5. Run the Application:

python main.py

The UI lives in web/ (index.html, styles.css, app.js, glass.js, spring.js). Set GTN_DEBUG=1 before starting to open the WebView developer tools.

Run the tests with:

python -m unittest discover tests

Building from Source
If you want to package the application into an executable (.exe) and create an installer, you will need two additional tools.

Install Build Tools:

pip install pyinstaller

Download and Install Inno Setup: https://jrsoftware.org/isinfo.php

Build the Executable:
Run the following command from the project root to create a single .exe file in the dist folder.

pyinstaller --name "Gaan ta Namao" --windowed --onefile --add-data "web;web" --add-binary "ffmpeg.exe;." --icon="logo.ico" main.py
