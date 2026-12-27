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
!define MAKER "Euclidean Media LLC"
!define RIGHTS "Copyright (c) 2026 ${MAKER}. All rights reserved."
Name "${NAME}"
Caption "${NAME} Setup"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32

; Looks like a setup wizard from the 90s, on purpose: grey square buttons, a blue screen behind it, clip art (art/draw.cjs)
; and pictures that change while it works. None of it shows with /S.
XPStyle off
ManifestDPIAware true
SetFont "MS Sans Serif" 8
BGGradient 0000C0 000000 FFFFFF
BGFont "Times New Roman" 36 700 /ITALIC
ShowInstDetails nevershow
AutoCloseWindow true
InstProgressFlags colored
InstallColors 0000FF C0C0C0
BrandingText "(c) 2026 ${MAKER}"
!define ART "art${SEP}"
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_BGCOLOR FFFFFF
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${ART}head.bmp"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ART}side.bmp"
!define MUI_ABORTWARNING
!define MUI_ABORTWARNING_TEXT "Setup is not finished yet. Do you want to stop?"

!define MUI_WELCOMEPAGE_TITLE "Welcome to ${NAME}!"
!define MUI_WELCOMEPAGE_TEXT "Campaign HQ was designed to make it easy for candidates and their campaign teams to talk, plan and work together. No computer skills needed.$\r$\n$\r$\nCalendar, call time, email, team chat, texting, outreach, fundraising and door knocking are all in one friendly hub.$\r$\n$\r$\nDesigned and made by ${MAKER}.$\r$\n$\r$\nPress Next to begin.$\r$\n$\r$\n${RIGHTS}"
!insertmacro MUI_PAGE_WELCOME

!define MUI_PAGE_HEADER_TEXT "Software License Agreement"
!define MUI_PAGE_HEADER_SUBTEXT "Please read this before you install."
!define MUI_LICENSEPAGE_TEXT_TOP "Scroll down to see all of it."
!define MUI_LICENSEPAGE_TEXT_BOTTOM "If you accept the agreement, press I Agree and setup will start."
!insertmacro MUI_PAGE_LICENSE "license.txt"

!define MUI_PAGE_HEADER_TEXT "Setting up ${NAME}"
!define MUI_PAGE_HEADER_SUBTEXT "Sit back and relax. This takes about a minute."
!define MUI_PAGE_CUSTOMFUNCTION_SHOW Slides
!insertmacro MUI_PAGE_INSTFILES

!define MUI_PAGE_CUSTOMFUNCTION_PRE Done
!define MUI_FINISHPAGE_TITLE "Way to go! You did it!"
!define MUI_FINISHPAGE_TEXT "${NAME} is on this computer.$\r$\n$\r$\nNext time, open it with the icon on your desktop.$\r$\n$\r$\n${RIGHTS}"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open ${NAME} now"
!define MUI_FINISHPAGE_RUN_FUNCTION StartApp
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
VIProductVersion "${VER}.0"
VIAddVersionKey "ProductName" "${NAME}"
VIAddVersionKey "FileDescription" "${NAME} Setup"
VIAddVersionKey "CompanyName" "${MAKER}"
VIAddVersionKey "LegalCopyright" "${RIGHTS}"
VIAddVersionKey "FileVersion" "${VER}"
VIAddVersionKey "ProductVersion" "${VER}"

; The picture under the progress bar. It is made here, where the window belongs, and the work below only changes it.
Var Picture
Var OldPicture
Function Slides
  InitPluginsDir
  File "/oname=$PLUGINSDIR\slide1.bmp" "${ART}slide1.bmp"
  File "/oname=$PLUGINSDIR\slide2.bmp" "${ART}slide2.bmp"
  File "/oname=$PLUGINSDIR\slide3.bmp" "${ART}slide3.bmp"
  File "/oname=$PLUGINSDIR\slide4.bmp" "${ART}slide4.bmp"
  FindWindow $0 "#32770" "" $HWNDPARENT
  ; As wide as the page, whatever size Windows draws things at, and below the bar.
  System::Call '*(i, i, i, i) p .r1'
  System::Call 'user32::GetClientRect(p r0, p r1)'
  System::Call '*$1(i, i, i .r2, i .r3)'
  System::Free $1
  IntOp $4 $2 * 150
  IntOp $4 $4 / 420
  IntOp $5 $3 - $4
  System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "", i 0x5000000E, i 0, i r5, i r2, i r4, p r0, p 0, p 0, p 0) p .r6'
  StrCpy $Picture $6
  Push 1
  Call ShowPicture
FunctionEnd
Function ShowPicture
  Exch $R9
  ${If} $Picture <> 0
    Push $2
    Push $3
    Push $7
    System::Call '*(i, i, i, i) p .r7'
    System::Call 'user32::GetClientRect(p $Picture, p r7)'
    System::Call '*$7(i, i, i .r2, i .r3)'
    System::Free $7
    System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\slide$R9.bmp", i 0, i r2, i r3, i 0x10) p .r7'
    ${If} $7 <> 0
      SendMessage $Picture 0x172 0 $7 $2 ; STM_SETIMAGE
      ${If} $OldPicture <> 0
        System::Call 'gdi32::DeleteObject(p $OldPicture)'
      ${EndIf}
      StrCpy $OldPicture $7
    ${EndIf}
    Pop $7
    Pop $3
    Pop $2
  ${EndIf}
  Pop $R9
FunctionEnd
!macro Slide N
  Push ${N}
  Call ShowPicture
!macroend
Function Done
  ; The last page has its own picture, and the sound Windows has always had for this.
  File "/oname=$PLUGINSDIR\modern-wizard.bmp" "${ART}done.bmp"
  ${If} ${FileExists} "$WINDIR\Media\tada.wav"
    System::Call 'winmm::PlaySound(t "$WINDIR\Media\tada.wav", p 0, i 0x20003)'
  ${EndIf}
FunctionEnd
Function StartApp
  Exec '"$INSTDIR\Campaign HQ.exe"'
FunctionEnd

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

; Opens the app after a silent setup that was asked to. After one somebody watched, the last page does it.
Function OpenApp
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/OPEN" $R1
  ${If} ${Errors}
  ${OrIfNot} ${Silent}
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
  ; Everything, in three parts only so that the picture can change in between.
  File /r "${APP}${SEP}resources"
  !insertmacro Slide 2
  File /r /x "resources" /x "Campaign HQ.exe" "${APP}${SEP}*"
  !insertmacro Slide 3
  File "${APP}${SEP}Campaign HQ.exe"
  File "/oname=License.txt" "license.txt"
  ${If} ${Errors}
  ${OrIfNot} ${FileExists} "$INSTDIR.new\Campaign HQ.exe"
  ${OrIfNot} ${FileExists} "$INSTDIR.new\resources\app.asar"
  ${OrIfNot} ${FileExists} "$INSTDIR.new\resources\server\campaign-hq.exe"
    Call Failed
    Quit
  ${EndIf}
  !insertmacro Slide 4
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
  WriteRegStr HKCU "${KEY}" "Publisher" "${MAKER}"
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
