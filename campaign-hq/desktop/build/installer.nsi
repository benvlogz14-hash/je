; Campaign HQ for Windows: open it once and it installs for this person only (no administrator password), puts an icon
; on the desktop and in the Start menu, and opens. Opening a newer copy updates it; what is saved stays.
; Built by build/pack.sh:  makensis -DAPP=<unpacked app folder> -DOUT=<file.exe> -DICON=<icon.ico> installer.nsi
Unicode true
!ifdef NSIS_WIN32_MAKENSIS
  !define SEP "\"
!else
  !define SEP "/"
!endif
!include "MUI2.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\CampaignHQ"
Name "Campaign HQ"
Caption "Campaign HQ"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Campaign HQ"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
ShowInstDetails nevershow
AutoCloseWindow true
BrandingText " "
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_PAGE_HEADER_TEXT "Setting up Campaign HQ"
!define MUI_PAGE_HEADER_SUBTEXT "It opens by itself in a moment."
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
VIProductVersion "1.0.0.0"
VIAddVersionKey "ProductName" "Campaign HQ"
VIAddVersionKey "FileDescription" "Campaign HQ setup"
VIAddVersionKey "CompanyName" "Euclidean Media"
VIAddVersionKey "LegalCopyright" "Euclidean Media"
VIAddVersionKey "FileVersion" "1.0.0"

!macro CloseApp
  nsExec::Exec 'taskkill /F /T /IM "Campaign HQ.exe"'
  Pop $0
  Sleep 800
!macroend

Section
  !insertmacro CloseApp
  RMDir /r "$INSTDIR\resources"
  SetOutPath "$INSTDIR"
  ClearErrors
  File /r "${APP}${SEP}*"
  IfErrors 0 +3
    MessageBox MB_ICONSTOP "Campaign HQ could not be copied to this computer. Close Campaign HQ if it is open, then open this file again." /SD IDOK
    Abort
  WriteUninstaller "$INSTDIR\Remove Campaign HQ.exe"
  CreateShortCut "$DESKTOP\Campaign HQ.lnk" "$INSTDIR\Campaign HQ.exe"
  CreateShortCut "$SMPROGRAMS\Campaign HQ.lnk" "$INSTDIR\Campaign HQ.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "Campaign HQ"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Campaign HQ.exe"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "1.0.0"
  WriteRegStr HKCU "${KEY}" "Publisher" "Euclidean Media"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Remove Campaign HQ.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  IfSilent +2
    Exec '"$INSTDIR\Campaign HQ.exe"'
SectionEnd

Section "Uninstall"
  !insertmacro CloseApp
  Delete "$DESKTOP\Campaign HQ.lnk"
  Delete "$SMPROGRAMS\Campaign HQ.lnk"
  DeleteRegKey HKCU "${KEY}"
  ; Only ever the folder this was installed into, and only when it really is ours.
  IfFileExists "$INSTDIR\Campaign HQ.exe" 0 +2
    RMDir /r "$INSTDIR"
SectionEnd
