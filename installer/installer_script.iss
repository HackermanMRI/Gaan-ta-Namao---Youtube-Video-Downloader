; Inno Setup Script for Gaan ta Namao

[Setup]
AppName=Gaan ta Namao
AppVersion=2.1
DefaultDirName={autopf}\Gaan ta Namao
DefaultGroupName=Gaan ta Namao
OutputBaseFilename=Gaan_ta_Namao_Setup
Compression=lzma2
SolidCompression=yes
OutputDir=Output
WizardStyle=modern
UninstallDisplayIcon={app}\Gaan ta Namao.exe
AppPublisher=DS Mrinmoy

[Files]
; Paths are relative to this script's folder (installer\), so the EXE comes from ..\dist
Source: "..\dist\Gaan ta Namao.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
; Start Menu Shortcut
Name: "{group}\Gaan ta Namao"; Filename: "{app}\Gaan ta Namao.exe"
; Desktop Shortcut
Name: "{autodesktop}\Gaan ta Namao"; Filename: "{app}\Gaan ta Namao.exe"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"

