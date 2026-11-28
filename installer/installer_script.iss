; Inno Setup Script for Gaan ta Namao

; Override from the command line, e.g. ISCC /DAppVersion=2.0 installer_script.iss
#ifndef AppVersion
  #define AppVersion "3.0"
#endif

[Setup]
AppName=Gaan ta Namao
AppVersion={#AppVersion}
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

