; TorikBot installer (Inno Setup 6). build.js runs this with the staged files.
; Installs for the current user only, so it never asks for administrator rights.
; build.js passes AppName, AppUserModelID and DataFolder from window\edition.json.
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
OutputBaseFilename={#AppName}-Setup-{#AppVersion}
#ifdef Sign
SignTool=torikbot
SignedUninstaller=yes
#endif

[Tasks]
Name: desktopicon; Description: "Put a {#AppName} icon on the desktop"

[InstallDelete]
; An update replaces the program files. Your data stays, and so does app\plugins: TorikBot updates the plugins
; there itself when it starts.
Type: filesandordirs; Name: "{app}\app\core"
Type: filesandordirs; Name: "{app}\app\node_modules"
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\window"
; Up to 1.0.1 TorikBot ran in a console window and the browser.
Type: filesandordirs; Name: "{app}\launcher"
Type: filesandordirs; Name: "{app}\app\plugin-library"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{userprograms}\{#AppName}"; Filename: "{app}\window\{#AppName}.exe"; WorkingDir: "{app}"; IconFilename: "{app}\torikbot.ico"; AppUserModelID: "{#AppUserModelID}"; Comment: "Open {#AppName}"
Name: "{userdesktop}\{#AppName}"; Filename: "{app}\window\{#AppName}.exe"; WorkingDir: "{app}"; IconFilename: "{app}\torikbot.ico"; AppUserModelID: "{#AppUserModelID}"; Comment: "Open {#AppName}"; Tasks: desktopicon

[Run]
Filename: "{app}\window\{#AppName}.exe"; WorkingDir: "{app}"; Description: "Start {#AppName} now"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\app"

[Code]
// Asks a running program to stop first, so its bots leave the server and no file is in use.
function StopRunning(): Boolean;
var Code: Integer; Script: String;
begin
  Result := True;
  Script := ExpandConstant('{app}\window\resources\app\stop.js');
  if not FileExists(Script) then
    Script := ExpandConstant('{app}\launcher\launch.js');   // up to 1.0.1
  if FileExists(Script) and Exec(ExpandConstant('{app}\runtime\node.exe'), '"' + Script + '" --stop', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code) then
    Result := Code = 0;
end;

var FolderKnown, NewInstall: Boolean; PluginsPage: TInputOptionWizardPage;

procedure InitializeWizard();
begin
  PluginsPage := CreateInputOptionPage(wpLicense, 'Plugins', 'Which plugins do you want to start with?',
    'Every job a bot can do is a plugin, such as storage, crafting or farming. You can add and remove plugins at any time on the Plugins page.', True, False);
  PluginsPage.Add('All plugins (recommended)');
  PluginsPage.Add('No plugins: I''ll add the ones I want myself');
  PluginsPage.SelectedValueIndex := 0;
  if ExpandConstant('{param:plugins|all}') = 'none' then
    PluginsPage.SelectedValueIndex := 1;
  NewInstall := not FileExists(ExpandConstant('{localappdata}\{#DataFolder}\data\storage.db'));
end;

// Someone who already uses it keeps the plugins they have.
function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = PluginsPage.ID) and not NewInstall;
end;

procedure CurStepChanged(Step: TSetupStep);
var Folder, Choice: String;
begin
  if (Step <> ssPostInstall) or not NewInstall then
    Exit;
  Folder := ExpandConstant('{localappdata}\{#DataFolder}\data');
  Choice := 'all';
  if PluginsPage.SelectedValueIndex = 1 then
    Choice := 'none';
  ForceDirectories(Folder);
  SaveStringToFile(Folder + '\plugins-choice.txt', Choice, False);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  FolderKnown := True;
  if not StopRunning() then
    Result := '{#AppName} is still running. Quit it from its icon by the clock, then try again.';
end;

// The program started this installer to update itself (window\updates.js): it comes back afterwards, also when
// something went wrong.
procedure DeinitializeSetup();
var Code: Integer; How, Param: String;
begin
  How := ExpandConstant('{param:relaunch|}');
  if (How = '') or not FolderKnown then
    Exit;
  // As it was: without a window, minimised, or behind the window somebody is using.
  Param := '';
  if (How = 'hidden') or (How = 'minimized') or (How = 'behind') then
    Param := '--' + How;
  Exec(ExpandConstant('{app}\window\{#AppName}.exe'), Param, ExpandConstant('{app}'), SW_SHOWNORMAL, ewNoWait, Code);
end;

function InitializeUninstall(): Boolean;
begin
  Result := StopRunning();
  if not Result and not UninstallSilent then
    MsgBox('{#AppName} is still running. Quit it from its icon by the clock, then try again.', mbInformation, MB_OK);
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
var Data: String;
begin
  Data := ExpandConstant('{localappdata}\{#DataFolder}');
  if (Step = usPostUninstall) and DirExists(Data) and not UninstallSilent then
    if MsgBox('Also delete your {#AppName} data (bots, saved logins, chests and settings)?' + #13#10 + #13#10 + Data, mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(Data, True, True, True);
end;
