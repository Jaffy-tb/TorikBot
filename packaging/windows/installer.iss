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
; Two at once would undo each other's work and leave TorikBot without its files. The second one ends and changes nothing.
SetupMutex={#AppName}-Setup,Global\{#AppName}-Setup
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
; there itself when it starts. Normally these are gone already: SetAside below moved them to {app}\previous.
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
Type: filesandordirs; Name: "{app}\previous"
Type: filesandordirs; Name: "{app}\previous-done"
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

// ---- An update either goes in completely or changes nothing.
// 1. A program that isn't part of the running TorikBot but runs from its folder: stop before TorikBot is touched.
// 2. TorikBot has stopped: every file that will be replaced has to be free.
// 3. The old files are moved to {app}\previous. They are deleted only after everything new is in place; when
//    anything fails before that, they go back and the old version starts again.
const SharingViolation = 32; LockViolation = 33;

function CreateFileW(Name: String; Access, Share, Security, Creation, Flags: LongWord; Template: LongWord): LongInt;
external 'CreateFileW@kernel32.dll stdcall';
function CloseHandle(H: LongInt): Boolean;
external 'CloseHandle@kernel32.dll stdcall';

var Aside, Finished: Boolean; Problem: String;

function ProblemFile(): String;
begin
  Result := ExpandConstant('{localappdata}\{#DataFolder}\window\update-problem.txt');   // read by window\updates.js
end;

function Parts(): TArrayOfString;
begin
  Result := ['runtime', 'window', 'launcher', 'app\core', 'app\node_modules', 'app\plugin-library', 'app\package.json',
    'LICENSE.txt', 'README.txt', 'THIRD_PARTY_NOTICES.txt', 'torikbot.ico'];
end;

function Exists(const Name: String): Boolean;
begin
  Result := FileExists(Name) or DirExists(Name);
end;

function InUse(const Name: String): Boolean;
var H, Error: LongInt;
begin
  Result := False;
  H := CreateFileW(Name, $C0000000, 0, 0, 3, $80, 0);   // read and write, shared with nobody
  Error := DLLGetLastError;
  if H <> -1 then
    CloseHandle(H)
  else
    Result := (Error = SharingViolation) or (Error = LockViolation);
end;

// The first file in there that is in use, or ''.
function FindInUse(const Name: String): String;
var Item: TFindRec;
begin
  Result := '';
  if FileExists(Name) then begin
    if InUse(Name) then Result := Name;
    Exit;
  end;
  if FindFirst(Name + '\*', Item) then
    try
      repeat
        if (Item.Name <> '.') and (Item.Name <> '..') and (Item.Attributes and $400 = 0) then   // $400: a link to somewhere else
          Result := FindInUse(Name + '\' + Item.Name);
      until (Result <> '') or not FindNext(Item);
    finally
      FindClose(Item);
    end;
end;

function ProgramOf(const P: Variant): String;
begin
  Result := '';
  try
    if not VarIsNull(P.ExecutablePath) then Result := P.ExecutablePath;
  except
  end;
  if Result = '' then
    try
      if not VarIsNull(P.CommandLine) then Result := P.CommandLine;
      StringChangeEx(Result, '"', '', True);
    except
    end;
end;

// Programs that run from TorikBot's folder: "node.exe (process 1234)". Others: only those that don't belong to a
// running TorikBot, so weren't started by its window.
function RunningFrom(const Others: Boolean): String;
var Locator, Service, List, P: Variant; I, J, N, Changed: Integer; Path, Home: String;
  Pid, Parent: array of Integer; Name: array of String; Inside, Ours: array of Boolean;
begin
  Result := '';
  try
    Home := Lowercase(ExpandConstant('{app}\'));
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\cimv2');
    List := Service.ExecQuery('SELECT * FROM Win32_Process');
    N := List.Count;
    SetArrayLength(Pid, N); SetArrayLength(Parent, N); SetArrayLength(Name, N); SetArrayLength(Inside, N); SetArrayLength(Ours, N);
    for I := 0 to N - 1 do begin
      P := List.ItemIndex(I);
      Pid[I] := P.ProcessId; Parent[I] := P.ParentProcessId; Name[I] := P.Name;
      Path := Lowercase(ProgramOf(P));
      Inside[I] := Pos(Home, Path) = 1;
      Ours[I] := Path = Home + Lowercase('window\{#AppName}.exe');
    end;
    repeat
      Changed := 0;
      for I := 0 to N - 1 do
        if not Ours[I] then
          for J := 0 to N - 1 do
            if Ours[J] and (Parent[I] = Pid[J]) and (I <> J) then begin
              Ours[I] := True; Changed := 1; Break;
            end;
    until Changed = 0;
    for I := 0 to N - 1 do
      if Inside[I] and not (Others and Ours[I]) then begin
        if Result <> '' then Result := Result + ', ';
        Result := Result + Name[I] + ' (process ' + IntToStr(Pid[I]) + ')';
      end;
  except
    Log('Could not list the running programs: ' + GetExceptionMessage);
  end;
end;

function Blocked(const What, Who: String): String;
begin
  Result := 'Another program is using ' + What;
  if Who <> '' then Result := Result + ': ' + Who;
  Result := Result + '. Nothing was changed. Close that program, or restart the PC, then try again.';
end;

// One of ours back from {app}\previous. A new file that can't be removed as a whole folder: file by file.
procedure PutBack(const Old, Name: String);
var Item: TFindRec;
begin
  if not DirExists(Old) then begin
    if FileExists(Old) then begin
      DeleteFile(Name);
      if not RenameFile(Old, Name) then Log('Could not put back ' + Name);
    end;
    Exit;
  end;
  if DirExists(Name) then DelTree(Name, True, True, True);
  if RenameFile(Old, Name) then Exit;
  ForceDirectories(Name);
  if FindFirst(Old + '\*', Item) then
    try
      repeat
        if (Item.Name <> '.') and (Item.Name <> '..') then PutBack(Old + '\' + Item.Name, Name + '\' + Item.Name);
      until not FindNext(Item);
    finally
      FindClose(Item);
    end;
  RemoveDir(Old);
end;

procedure PutAllBack();
var I: Integer; List: TArrayOfString; Home: String;
begin
  Home := ExpandConstant('{app}\'); List := Parts();
  for I := 0 to GetArrayLength(List) - 1 do
    if Exists(Home + 'previous\' + List[I]) then PutBack(Home + 'previous\' + List[I], Home + List[I]);
  RemoveDir(Home + 'previous\app'); RemoveDir(Home + 'previous');
  Aside := False;
end;

// '' when all old files are in {app}\previous, else why not; then everything is where it was.
function SetAside(): String;
var I, Try_: Integer; List: TArrayOfString; Home, Held: String;
begin
  Result := ''; Home := ExpandConstant('{app}\'); List := Parts();
  DelTree(Home + 'previous-done', True, True, True);
  if DirExists(Home + 'previous') then PutAllBack();   // the PC went off during an update
  // A program that has only just ended, or a virus scanner, lets go within seconds.
  for Try_ := 1 to 40 do begin
    Held := '';
    for I := 0 to GetArrayLength(List) - 1 do
      if Held = '' then Held := FindInUse(Home + List[I]);
    if Held = '' then Break;
    Sleep(500);
  end;
  if Held <> '' then begin
    Result := Blocked(Copy(Held, Length(Home) + 1, Length(Held)), RunningFrom(False));
    Exit;
  end;
  ForceDirectories(Home + 'previous\app');
  Aside := True;
  for I := 0 to GetArrayLength(List) - 1 do begin
    if not Exists(Home + List[I]) then Continue;
    for Try_ := 1 to 20 do begin
      if RenameFile(Home + List[I], Home + 'previous\' + List[I]) then Break;
      Sleep(500);
    end;
    if Exists(Home + List[I]) then begin
      Result := Blocked(List[I], RunningFrom(False));
      PutAllBack();
      Exit;
    end;
  end;
end;

var FolderKnown, Untouched, NewInstall: Boolean; PluginsPage: TInputOptionWizardPage;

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
  if Step = ssPostInstall then begin
    Finished := True;
    // First another name, so what can't be deleted is never taken for an unfinished update.
    if Aside and RenameFile(ExpandConstant('{app}\previous'), ExpandConstant('{app}\previous-done')) then
      DelTree(ExpandConstant('{app}\previous-done'), True, True, True);
  end;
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
var Who: String;
begin
  FolderKnown := True; Untouched := True;
  if DirExists(ExpandConstant('{app}\window')) then   // up to 1.0.1 TorikBot itself had no window
    Who := RunningFrom(True);
  if Who <> '' then
    Result := Blocked('{#AppName}''s files', Who)
  else begin
    Untouched := False;
    if not StopRunning() then
      Result := '{#AppName} is still running. Quit it from its icon by the clock, then try again.'
    else
      Result := SetAside();
  end;
  Problem := Result;
end;

// The program started this installer to update itself (window\updates.js): it comes back afterwards, also when
// something went wrong.
procedure DeinitializeSetup();
var Code: Integer; How, Param: String;
begin
  if FolderKnown and Finished then
    DeleteFile(ProblemFile())
  else if FolderKnown then begin
    if Aside then begin
      PutAllBack();
      Problem := 'The new files could not be put in place, so the old version is back.';
    end;
    if Problem <> '' then begin
      ForceDirectories(ExtractFileDir(ProblemFile()));
      SaveStringToFile(ProblemFile(), Problem, False);
    end;
  end;
  How := ExpandConstant('{param:relaunch|}');
  if (How = '') or not FolderKnown or Untouched then   // untouched: it is still running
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
