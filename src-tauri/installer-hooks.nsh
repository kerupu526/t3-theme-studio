; Tauri NSIS installer hooks.
; 0.8 and older were Electron apps installed by electron-builder (per user, %LOCALAPPDATA%\Programs\T3 Theme Studio).
; Its uninstall key is fixed (derived from the appId kerupu526.t3-theme-studio), so remove that version
; quietly before installing 1.0. Recent files (%LOCALAPPDATA%\t3-theme-studio\recent.json) are kept.
!define OLD_ELECTRON_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ec474900-e291-589c-a262-cd7b9427eb9f"

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $R1 HKCU "${OLD_ELECTRON_KEY}" "InstallLocation"
  ${If} $R1 != ""
  ${AndIf} ${FileExists} "$R1\Uninstall T3 Theme Studio.exe"
    DetailPrint "이전 버전(Electron)을 지우는 중: $R1"
    ; the old app must not be running
    nsExec::Exec 'taskkill /F /IM "T3 Theme Studio.exe" /FI "MODULES eq ffmpeg.dll"'
    ; _?= runs the uninstaller in place, so ExecWait really waits for it
    ExecWait '"$R1\Uninstall T3 Theme Studio.exe" /currentuser /S _?=$R1'
    Delete "$R1\Uninstall T3 Theme Studio.exe"
    RMDir "$R1"
    DeleteRegKey HKCU "${OLD_ELECTRON_KEY}"
  ${EndIf}
!macroend
