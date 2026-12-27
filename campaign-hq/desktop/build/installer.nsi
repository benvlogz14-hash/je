; Campaign HQ for Windows: open it once and it installs for this person only (no administrator password), puts an icon
; on the desktop and in the Start menu, and opens. Opening a newer copy updates it; what is saved stays.
; Built by build/pack.sh:  makensis -DAPP=<unpacked app folder> -DOUT=<file.exe> -DICON=<icon.ico> -DVER=1.2.3 installer.nsi
; /S works without a window; the app updates itself with /S /OPEN, which opens the app again afterwards (update.js).
Unicode true
!ifdef NSIS_WIN32_MAKENSIS
  !define SEP "\"
!else
  !define SEP "/"
!endif
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!ifndef VER
  !define VER "1.0.0"
!endif
; The demo (-DDEMO) is a program of its own, beside the real one: another folder, icon name and entry in Windows.
!ifdef DEMO
  !define NAME "Campaign HQ Demo"
  !define ID "CampaignHQDemo"
!else
  !define NAME "Campaign HQ"
  !define ID "CampaignHQ"
!endif
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
Name "${NAME}"
Caption "${NAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
ShowInstDetails nevershow
AutoCloseWindow true
BrandingText " "
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_PAGE_HEADER_TEXT "Setting up ${NAME}"
!define MUI_PAGE_HEADER_SUBTEXT "It opens by itself in a moment."
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
VIProductVersion "${VER}.0"
VIAddVersionKey "ProductName" "Campaign HQ"
VIAddVersionKey "FileDescription" "Campaign HQ setup"
VIAddVersionKey "CompanyName" "Euclidean Media"
VIAddVersionKey "LegalCopyright" "Euclidean Media"
VIAddVersionKey "FileVersion" "${VER}"

; Closes the copy installed here, its small server too, even one left behind by a crash. Other programs are left alone.
; When its window stays open (it is asking about something not saved yet), the person is told before it is ended.
!macro CloseApp WAIT
  InitPluginsDir
  File "/oname=$PLUGINSDIR\close-app.ps1" "close-app.ps1"
  nsExec::Exec 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\close-app.ps1" -Dir "$INSTDIR" -Wait ${WAIT} -Ask'
  Pop $0
  ${If} $0 == 99
    MessageBox MB_ICONINFORMATION "Campaign HQ is still open. If you were typing something, save it and close Campaign HQ. Then press OK here." /SD IDOK
    nsExec::Exec 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\close-app.ps1" -Dir "$INSTDIR" -Wait 5'
    Pop $0
  ${EndIf}
  ${If} $0 != 0 ; no PowerShell, or something would not stop: the app, and the small server it started
!ifndef DEMO ; (by name this would end the real one too)
    nsExec::Exec 'taskkill /F /T /IM "Campaign HQ.exe"'
    Pop $0
!endif
    Sleep 800
  ${EndIf}
!macroend

; The new copy is unpacked beside the old one, which is only moved out of the way once every new file is in place, and is
; put back if the last step fails. Something that opens is there at every moment.
Var Tries
!macro Begin
  ; Always this folder: the whole of it is swapped or removed, so it must hold nothing else.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${NAME}"
  ; Opened twice (it takes a moment to appear): two at once would delete each other's files, so the second one ends.
  System::Call 'kernel32::CreateMutex(p 0, i 1, t "${ID}Setup") p .r1 ?e'
  Pop $0
  ${If} $0 = 183
    Quit
  ${EndIf}
!macroend
Function .onInit
  !insertmacro Begin
FunctionEnd
Function un.onInit
  !insertmacro Begin
FunctionEnd

; Opens the app: always after a setup somebody watched, and after a silent one that was asked to.
Function OpenApp
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/OPEN" $R1
  ${If} ${Errors}
  ${AndIf} ${Silent}
    Return
  ${EndIf}
  Exec '"$INSTDIR\Campaign HQ.exe"'
FunctionEnd

Function Failed
  SetOutPath "$TEMP"
  ; Stopped between the two renames: the copy that worked goes back, however long another program holds on to it.
  StrCpy $Tries 0
  ${DoWhile} $Tries < 60
    ${If} ${FileExists} "$INSTDIR\Campaign HQ.exe"
    ${OrIfNot} ${FileExists} "$INSTDIR.old\Campaign HQ.exe"
      ${ExitDo}
    ${EndIf}
    RMDir /r "$INSTDIR"
    Rename "$INSTDIR.old" "$INSTDIR"
    Sleep 1000
    IntOp $Tries $Tries + 1
  ${Loop}
  RMDir /r "$INSTDIR.new"
  ${If} ${FileExists} "$INSTDIR\Campaign HQ.exe"
    MessageBox MB_ICONEXCLAMATION "The new version could not be put on this computer. The one you had still works, and what you saved is safe. Restart the computer, then open this file again." /SD IDOK
    ${If} ${Silent}
      Call OpenApp ; an update that did not go in: they still get the app back
    ${EndIf}
  ${Else}
    MessageBox MB_ICONSTOP "Campaign HQ could not be put on this computer. Check that the disk is not full, restart the computer, then open this file again." /SD IDOK
  ${EndIf}
  SetErrorLevel 2
FunctionEnd
Function .onInstFailed ; a file could not be written, and Cancel was pressed
  Call Failed
FunctionEnd

Section
  ; A computer that went off half way through an earlier update: put the old copy back first.
  ${IfNot} ${FileExists} "$INSTDIR\Campaign HQ.exe"
  ${AndIf} ${FileExists} "$INSTDIR.old\Campaign HQ.exe"
    RMDir /r "$INSTDIR"
    Rename "$INSTDIR.old" "$INSTDIR"
  ${EndIf}
  RMDir /r "$INSTDIR.new"
  SetOutPath "$INSTDIR.new"
  ClearErrors
  File /r "${APP}${SEP}*"
  ${If} ${Errors}
  ${OrIfNot} ${FileExists} "$INSTDIR.new\Campaign HQ.exe"
  ${OrIfNot} ${FileExists} "$INSTDIR.new\resources\app.asar"
  ${OrIfNot} ${FileExists} "$INSTDIR.new\resources\server\campaign-hq.exe"
    Call Failed
    Quit
  ${EndIf}
  WriteUninstaller "$INSTDIR.new\Remove Campaign HQ.exe"

  ; Windows does not move a folder that a program is standing in, and this one is.
  SetOutPath "$TEMP"
  swap:
  StrCpy $Tries 0
  ${Do}
    ${If} $Tries = 0
      !insertmacro CloseApp 15
    ${Else}
      !insertmacro CloseApp 0
      Sleep 1500
    ${EndIf}
    ; What is there now steps aside. The copy that worked is only ever deleted when another one that works is in place.
    ${If} ${FileExists} "$INSTDIR\Campaign HQ.exe"
      RMDir /r "$INSTDIR.old"
      Rename "$INSTDIR" "$INSTDIR.old"
    ${ElseIf} ${FileExists} "$INSTDIR\*.*"
      RMDir /r "$INSTDIR"
    ${EndIf}
    ${IfNot} ${FileExists} "$INSTDIR\*.*"
      Rename "$INSTDIR.new" "$INSTDIR"
      ${If} ${FileExists} "$INSTDIR\Campaign HQ.exe"
        Goto swapped
      ${EndIf}
      Rename "$INSTDIR" "$INSTDIR.new"
      Rename "$INSTDIR.old" "$INSTDIR"
    ${EndIf}
    IntOp $Tries $Tries + 1
  ${LoopUntil} $Tries >= 6
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Another program is using Campaign HQ's files, so the new version is not in place yet. Close Campaign HQ and any open folder windows, wait a moment, then press Retry." /SD IDCANCEL IDRETRY swap
  Call Failed
  Quit
  swapped:
  RMDir /r "$INSTDIR.old"
  SetOutPath "$INSTDIR"
  CreateShortCut "$DESKTOP\${NAME}.lnk" "$INSTDIR\Campaign HQ.exe"
  CreateShortCut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\Campaign HQ.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Campaign HQ.exe"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VER}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Euclidean Media"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Remove Campaign HQ.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  Call OpenApp
SectionEnd

Section "Uninstall"
  !insertmacro CloseApp 5
  Delete "$DESKTOP\${NAME}.lnk"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  DeleteRegKey HKCU "${KEY}"
  ; Only ever the folder this was installed into, and only when it really is ours.
  IfFileExists "$INSTDIR\Campaign HQ.exe" 0 +2
    RMDir /r "$INSTDIR"
  RMDir /r "$INSTDIR.old"
  RMDir /r "$INSTDIR.new"
SectionEnd
