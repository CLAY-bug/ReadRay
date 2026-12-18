; NSIS only. Build a small, temporary helper from the same source for both installers.
; It accepts three fixed actions, never a caller-supplied path or credential name.
!system 'rustc --edition=2021 --crate-name readray_cleanup -C opt-level=s -C panic=abort "${__FILEDIR__}\cleanup.rs" -o "${RR_TOOL}"' = 0

!if "${INSTALLMODE}" != "currentUser"
  !error "ReadRay cleanup requires a current-user installation"
!endif

Var LegacyVersion
Var LegacyDir
Var LegacyConfirmed

SetFont /LANG=${LANG_SIMPCHINESE} "Microsoft YaHei UI" 9

LangString rrTitle ${LANG_SIMPCHINESE} "检测到旧版本 ReadRay"
LangString rrTitle ${LANG_ENGLISH} "An older version of ReadRay is installed"
LangString rrIntro ${LANG_SIMPCHINESE} "安装新版本前，需要先卸载 ReadRay $LegacyVersion。"
LangString rrIntro ${LANG_ENGLISH} "ReadRay $LegacyVersion must be uninstalled before continuing."
LangString rrDetails ${LANG_SIMPCHINESE} "旧版的个人设置、历史记录及本机 API Key 将被永久清除。$\r$\n$\r$\n已导出的备份不受影响。"
LangString rrDetails ${LANG_ENGLISH} "The old version’s settings, history and saved API key will be permanently deleted.$\r$\n$\r$\nExported backups will be kept."
LangString rrContinue ${LANG_SIMPCHINESE} "卸载并继续"
LangString rrContinue ${LANG_ENGLISH} "Replace"
LangString rrCancel ${LANG_SIMPCHINESE} "取消安装"
LangString rrCancel ${LANG_ENGLISH} "Cancel"
LangString rrDeleteData ${LANG_SIMPCHINESE} "同时删除个人设置、缓存和本机 API Key"
LangString rrDeleteData ${LANG_ENGLISH} "Also remove my settings, cache and saved API key"
LangString rrInvalid ${LANG_SIMPCHINESE} "无法核实 ReadRay 的安装记录或程序文件。安装已停止，请检查 Windows 已安装的应用。"
LangString rrInvalid ${LANG_ENGLISH} "Could not verify the ReadRay registration or program files. Setup stopped. Check Installed apps in Windows."
LangString rrNewer ${LANG_SIMPCHINESE} "本机已安装更高版本的 ReadRay，无法降级到 ${VERSION}。"
LangString rrNewer ${LANG_ENGLISH} "A newer ReadRay version is installed. Downgrading to ${VERSION} is not supported."
LangString rrRemoveFailed ${LANG_SIMPCHINESE} "旧版未能完整卸载。请退出旧版后重试，或通过 Windows 已安装的应用卸载它。"
LangString rrRemoveFailed ${LANG_ENGLISH} "The old version could not be removed. Exit ReadRay and retry or uninstall it from Installed apps in Windows."
LangString rrBusy ${LANG_SIMPCHINESE} "无法完成数据清理。请退出 ReadRay 并关闭占用文件的程序，然后重试。"
LangString rrBusy ${LANG_ENGLISH} "Could not finish cleanup. Exit ReadRay, close programs using its files and retry."
LangString rrUnsafe ${LANG_SIMPCHINESE} "检测到异常路径或目录链接。为保护其他文件，已停止清理。"
LangString rrUnsafe ${LANG_ENGLISH} "An unexpected path or directory link was found. Cleanup stopped to protect other files."
LangString rrBackup ${LANG_SIMPCHINESE} "缓存目录中有数据库备份。请先将备份移出 EBWebView 文件夹，然后重试。"
LangString rrBackup ${LANG_ENGLISH} "A database backup was found in the cache. Move it out of EBWebView before retrying."
LangString rrCredential ${LANG_SIMPCHINESE} "部分本机凭据未能清除。请检查 Windows 凭据管理器后重试。"
LangString rrCredential ${LANG_ENGLISH} "Some saved credentials could not be removed. Check Windows Credential Manager and retry."

!macro StopSetup message
  MessageBox MB_OK|MB_ICONSTOP "$(${message})" /SD IDOK
  SetErrorLevel 2
  Quit
!macroend

; Validate the per-user registration written by both 0.1.x releases. Never execute a
; command taken from UninstallString, nor use the user's NEW destination for removal.
Function ReadRayDetect
  StrCpy $LegacyVersion ""
  StrCpy $LegacyDir ""
  ReadRegStr $0 HKCU "${UNINSTKEY}" "DisplayVersion"
  ReadRegStr $1 HKCU "${UNINSTKEY}" "UninstallString"
  StrCmp "$0$1" "" done

  ReadRegStr $2 HKCU "${UNINSTKEY}" "DisplayName"
  ReadRegStr $3 HKCU "${UNINSTKEY}" "Publisher"
  StrCmp $2 "${PRODUCTNAME}" 0 invalid
  StrCmp $3 "${MANUFACTURER}" 0 invalid
  StrCmp $0 "" invalid
  nsis_tauri_utils::SemverCompare "${VERSION}" $0
  Pop $2
  StrCmp $2 "0" done
  StrCmp $2 "-1" newer
  StrCmp $2 "1" 0 invalid
  StrCpy $2 $0 4
  StrCmp $2 "0.1." 0 done

  ReadRegStr $LegacyDir HKCU "${MANUPRODUCTKEY}" ""
  ReadRegStr $2 HKCU "${UNINSTKEY}" "InstallLocation"
  StrCmp $LegacyDir "" invalid
  StrCmp $2 '"$LegacyDir"' 0 invalid

  ; Only an installed 0.1.x binary can lead to the destructive replacement flow.
  ; Missing files on a local drive are stale metadata, not consent to clear data.
  ; Keep blocking ambiguous paths, access errors and unavailable volumes.
  StrCpy $4 $LegacyDir
  System::Call 'kernel32::GetFullPathNameW(w r4, i ${NSIS_MAX_STRLEN}, w .r5, p 0) i .r6'
  ${If} $6 == 0
  ${OrIf} $6 >= ${NSIS_MAX_STRLEN}
  ${OrIf} $5 != $LegacyDir
    Goto invalid
  ${EndIf}
  StrCpy $4 "$LegacyDir\${MAINBINARYNAME}.exe"
  System::Call 'kernel32::GetFileAttributesW(w r4) i .r5 ?e'
  Pop $6
  ${If} $5 == -1
    ${If} $6 != 2
    ${AndIf} $6 != 3
      Goto invalid
    ${EndIf}
    StrCpy $5 $LegacyDir 3
    System::Call 'kernel32::GetDriveTypeW(w r5) i .r6'
    StrCmp $6 3 done invalid
  ${EndIf}

  ReadRegStr $3 HKCU "${UNINSTKEY}" "MainBinaryName"
  StrCmp $1 '"$LegacyDir\uninstall.exe"' 0 invalid
  StrCmp $3 "${MAINBINARYNAME}.exe" 0 invalid
  GetFullPathName $4 "$LegacyDir"
  StrCmp $4 $LegacyDir 0 invalid
  IfFileExists "$LegacyDir\uninstall.exe" 0 invalid
  ClearErrors
  GetDLLVersion "$LegacyDir\${MAINBINARYNAME}.exe" $2 $3
  IfErrors invalid
  ; Major and minor occupy the high DWORD of the file version.
  StrCmp $2 1 0 invalid
  StrCpy $LegacyVersion $0
  done:
    Return
  newer:
    !insertmacro StopSetup rrNewer
  invalid:
    !insertmacro StopSetup rrInvalid
FunctionEnd

; If the replacement page will be skipped, this is the last step before copying.
Function ReadRayStartMenuShow
  ${If} $LegacyVersion == ""
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
  ${EndIf}
FunctionEnd

; This page is intentionally shown for /P /UPDATE as well as interactive installs.
Function ReadRayConfirm
  StrCmp $LegacyVersion "" 0 +2
    Abort
  StrCpy $LegacyConfirmed ""
  !insertmacro MUI_HEADER_TEXT "$(rrTitle)" "$(rrIntro)"
  nsDialogs::Create 1018
  Pop $0
  StrCmp $0 "error" 0 +2
    Abort
  GetDlgItem $1 $HWNDPARENT 1
  GetDlgItem $2 $HWNDPARENT 2
  ${If} $PassiveMode == 1
    GetDlgItem $3 $HWNDPARENT 3
    ShowWindow $3 ${SW_HIDE}
  ${EndIf}
  ${NSD_CreateLabel} 0 8u 100% 95u "$(rrDetails)"
  SendMessage $1 ${WM_SETTEXT} 0 "STR:$(rrContinue)"
  Pop $0
  SendMessage $2 ${WM_SETTEXT} 0 "STR:$(rrCancel)"
  ${NSD_SetFocus} $2
  nsDialogs::Show
FunctionEnd

Function ReadRayAccept
  StrCpy $LegacyConfirmed "$LegacyVersion|$LegacyDir"
FunctionEnd

; Re-read before any destructive action. No UI (/S) means no consent.
Function ReadRayVerifyConsent
  Call ReadRayDetect
  ${If} $LegacyVersion != ""
    ${If} $LegacyConfirmed != "$LegacyVersion|$LegacyDir"
    ${OrIf} ${Silent}
      SetErrorLevel 1
      Quit
    ${EndIf}
    ; Restore the shortcuts removed by the legacy uninstaller, including /UPDATE.
    StrCpy $UpdateMode 0
  ${ElseIf} $LegacyConfirmed != ""
    !insertmacro StopSetup rrInvalid
  ${EndIf}
FunctionEnd

!macro RunCleanup action
  retry_${action}:
  ClearErrors
  ExecWait '"$PLUGINSDIR\rr-cleanup.exe" ${action}' $0
  IfErrors busy_${action}
  StrCmp $0 0 done_${action}
  busy_${action}:
  StrCpy $1 "$(rrBusy)"
  ${If} $0 == 3
    StrCpy $1 "$(rrUnsafe)"
  ${ElseIf} $0 == 4
    StrCpy $1 "$(rrBackup)"
  ${ElseIf} $0 == 5
    StrCpy $1 "$(rrCredential)"
  ${EndIf}
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$1" /SD IDCANCEL IDRETRY retry_${action}
  SetErrorLevel 2
  Quit
  done_${action}:
!macroend

Function ReadRayReplace
  Call ReadRayVerifyConsent
  StrCmp $LegacyVersion "" done
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "/oname=rr-cleanup.exe" "${RR_TOOL}"
  !insertmacro RunCleanup check-legacy
  ; Run a temporary copy synchronously. _?= must be last and unquoted.
  ; /S suppresses the old broad "delete app data" checkbox. This is not /UPDATE.
  ClearErrors
  CopyFiles /SILENT "$LegacyDir\uninstall.exe" "$PLUGINSDIR\rr-old-uninstall.exe"
  IfErrors failed
  ExecWait '"$PLUGINSDIR\rr-old-uninstall.exe" /S _?=$LegacyDir' $0
  IfErrors failed
  StrCmp $0 0 0 failed
  IfFileExists "$LegacyDir\${MAINBINARYNAME}.exe" failed
  ReadRegStr $0 HKCU "${UNINSTKEY}" "UninstallString"
  StrCmp $0 "" 0 failed
  !insertmacro RunCleanup remove-legacy
  Goto done
  failed:
    !insertmacro StopSetup rrRemoveFailed
  done:
FunctionEnd

Function un.ReadRayCleanup
  ${If} $DeleteAppDataCheckboxState == 1
  ${AndIf} $UpdateMode != 1
  ${AndIf} $PassiveMode != 1
  ${AndIfNot} ${Silent}
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "/oname=rr-cleanup.exe" "${RR_TOOL}"
    !insertmacro RunCleanup remove-desktop
  ${EndIf}
FunctionEnd
