; TorikBot installer (Inno Setup 6). build.js runs this with the staged files.
; Installs for the current user only, so it never asks for administrator rights.
#define AppName "TorikBot"
#define Publisher "TorikNet"

[Setup]
AppId={{6F1C2B5E-6B0B-4B53-9B39-9B8A3D0C7E41}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#Publisher}
AppPublisherURL=https://www.toriknet.workers.dev
AppSupportURL=https://www.toriknet.workers.dev
VersionInfoVersion={#FileVersion}
VersionInfoProductVersion={#FileVersion}
VersionInfoProductTextVersion={#AppVersion}
VersionInfoDescription={#AppName} setup
VersionInfoCompany={#Publisher}
VersionInfoCopyright=Copyright (C) 2026 TorikNet. GPL-3.0.
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\{#AppName}
DisableProgramGroupPage=yes
DisableDirPage=auto
LicenseFile={#Stage}\LICENSE.txt
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
Compression=lzma2/max
SolidCompression=yes
LZMANumBlockThreads=2
WizardStyle=modern
SetupIconFile={#Stage}\torikbot.ico
UninstallDisplayIcon={app}\torikbot.ico
UninstallDisplayName={#AppName}
CloseApplications=yes
OutputDir={#Out}
OutputBaseFilename=TorikBot-Setup-{#AppVersion}
#ifdef Sign
SignTool=torikbot
SignedUninstaller=yes
#endif

[Tasks]
Name: desktopicon; Description: "Put a TorikBot icon on the desktop"

[InstallDelete]
; An update replaces the program files. Plugins you added yourself and your data stay.
Type: filesandordirs; Name: "{app}\app\core"
Type: filesandordirs; Name: "{app}\app\node_modules"
Type: filesandordirs; Name: "{app}\runtime"
#include "plugins.iss"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{userprograms}\{#AppName}"; Filename: "{app}\runtime\node.exe"; Parameters: """{app}\launcher\launch.js"""; WorkingDir: "{app}"; IconFilename: "{app}\torikbot.ico"; Comment: "Start TorikBot and open its dashboard"
Name: "{userdesktop}\{#AppName}"; Filename: "{app}\runtime\node.exe"; Parameters: """{app}\launcher\launch.js"""; WorkingDir: "{app}"; IconFilename: "{app}\torikbot.ico"; Comment: "Start TorikBot and open its dashboard"; Tasks: desktopicon

[Run]
Filename: "{app}\runtime\node.exe"; Parameters: """{app}\launcher\launch.js"""; WorkingDir: "{app}"; Description: "Start TorikBot now"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\app"

[Code]
// Asks a running TorikBot to stop first, so its bots leave the server and no file is in use.
function StopTorikBot(): Boolean;
var Code: Integer;
begin
  Result := True;
  if FileExists(ExpandConstant('{app}\launcher\stop-hook.js')) then
    if Exec(ExpandConstant('{app}\runtime\node.exe'), '"' + ExpandConstant('{app}\launcher\launch.js') + '" --stop', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code) then
      Result := Code = 0;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  if not StopTorikBot() then
    Result := 'TorikBot is still running. Close its window, then try again.';
end;

function InitializeUninstall(): Boolean;
begin
  Result := StopTorikBot();
  if not Result and not UninstallSilent then
    MsgBox('TorikBot is still running. Close its window, then try again.', mbInformation, MB_OK);
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
var Data: String;
begin
  Data := ExpandConstant('{localappdata}\TorikBot');
  if (Step = usPostUninstall) and DirExists(Data) and not UninstallSilent then
    if MsgBox('Also delete your TorikBot data (bots, saved logins, chests and settings)?' + #13#10 + #13#10 + Data, mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(Data, True, True, True);
end;
