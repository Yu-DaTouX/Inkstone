; 更新时让安装器少等，装不上时保住旧版：由 installer.nsh 引入。

!include "getProcessInfo.nsh"
Var pid
Var yanMoveFailed

; 把一个目录里的东西改名搬进另一个目录；目标里已有同名目录（比如有终端停在里面删不掉）就进去逐个搬
!macro yanMoveFunction UN
Function ${UN}yanMoveInto
  Exch $R1
  Exch
  Exch $R0
  Push $R2
  Push $R3
  FindFirst $R2 $R3 "$R0\*.*"
  ${doUntil} $R3 == ""
    ${if} $R3 != "."
    ${andIf} $R3 != ".."
      ClearErrors
      Rename "$R0\$R3" "$R1\$R3"
      ${if} ${Errors}
        ${if} ${FileExists} "$R0\$R3\*.*"
          CreateDirectory "$R1\$R3"
          Push "$R0\$R3"
          Push "$R1\$R3"
          Call ${UN}yanMoveInto
        ${else}
          Delete "$R1\$R3"
          ClearErrors
          Rename "$R0\$R3" "$R1\$R3"
          ${if} ${Errors}
            StrCpy $yanMoveFailed 1
          ${endIf}
        ${endIf}
      ${endIf}
    ${endIf}
    ClearErrors
    FindNext $R2 $R3
    ${if} ${Errors}
      StrCpy $R3 ""
    ${endIf}
  ${loop}
  FindClose $R2
  ClearErrors
  Pop $R3
  Pop $R2
  Pop $R0
  Pop $R1
FunctionEnd
!macroend

!ifdef BUILD_UNINSTALLER
!insertmacro yanMoveFunction "un."

; electron-builder 更新时把旧版整份搬到临时目录再删，装在别的盘就要在系统盘上腾出同样大的空间、真的复制一遍。
; 改为在同一个盘上改名挪到旁边再删；有文件被占用时原样放回去，让安装器保留旧版
!macro customRemoveFiles
  ${if} ${isUpdated}
    StrCpy $R9 "$INSTDIR.yan-old"
    RMDir /r "$R9"
    ${if} ${FileExists} "$R9\*.*"
      StrCpy $R9 "$PLUGINSDIR\old-install"
    ${endIf}
    CreateDirectory "$R9"
    StrCpy $yanMoveFailed 0
    Push "$INSTDIR"
    Push "$R9"
    Call un.yanMoveInto
    ${if} $yanMoveFailed == 1
      StrCpy $yanMoveFailed 0
      Push "$R9"
      Push "$INSTDIR"
      Call un.yanMoveInto
      ${if} $yanMoveFailed == 0
        RMDir /r "$R9"
      ${endIf}
      Abort `Can't move "$INSTDIR".`
    ${endIf}
    RMDir /r "$R9"
  ${endIf}
  SetOutPath $TEMP
  RMDir /r $INSTDIR
!macroend

!else
!insertmacro yanMoveFunction ""
Var yanStage
Var yanRound
!define /math YAN_UNPACKED_MB ${APP_64_UNPACKED_SIZE} / 1024
!define /math YAN_NEED_MB ${YAN_UNPACKED_MB} + 20
!define /math YAN_SPACE_MB ${YAN_UNPACKED_MB} + 100

; 装不上新版就不动旧版。砚自己发起的更新要把旧版重新打开，不能让它就此消失，也不能弹一个没人会点的系统框卡在那里。
!macro yanKeepOld REASON
  SetOutPath "$PLUGINSDIR"
  ${if} $yanStage != ""
    RMDir /r "$yanStage"
  ${endIf}
  ${if} ${Silent}
    ${if} ${isForceRun}
      ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "--updated --update-kept=${REASON}"
    ${endIf}
  ${elseIf} $LANGUAGE == 1033
    !if "${REASON}" == "space"
      MessageBox MB_OK|MB_ICONEXCLAMATION "There is not enough free disk space to install the new version. Your current version has not been changed. Free up about ${YAN_SPACE_MB} MB and try again."
    !else if "${REASON}" == "unpack"
      MessageBox MB_OK|MB_ICONEXCLAMATION "The new version could not be unpacked completely. The disk may be full, or security software may have blocked it. Your current version has not been changed."
    !else
      MessageBox MB_OK|MB_ICONEXCLAMATION "Another program is using Inkstone's files, so it could not be replaced. Your current version has not been changed. Close that program (for example a terminal opened in the install folder) and try again."
    !endif
  ${else}
    !if "${REASON}" == "space"
      MessageBox MB_OK|MB_ICONEXCLAMATION "磁盘空间不够，装不了新版。砚还是原来的版本，没有改动。请腾出约 ${YAN_SPACE_MB} MB 后再试。"
    !else if "${REASON}" == "unpack"
      MessageBox MB_OK|MB_ICONEXCLAMATION "新版文件没能完整解压，可能是磁盘满了，或被安全软件拦住。砚还是原来的版本，没有改动。"
    !else
      MessageBox MB_OK|MB_ICONEXCLAMATION "有别的程序正占用砚的文件，换不成新版。砚还是原来的版本，没有改动。请关掉占用的程序（比如停在安装目录里的终端）后再试。"
    !endif
  ${endIf}
  SetErrorLevel 2
  Quit
!macroend

; electron-builder 在这里弹「卸载旧版失败」的系统框，静默安装时也弹。旧卸载程序失败时会把挪走的文件放回去，所以旧版还能用。
; 它自己只试五次、六七秒；杀毒扫描占用文件常常不止这么久，没人看着的更新再多试两轮
!macro customUnInstallCheck
  ${ifNot} ${Errors}
  ${andIf} $R0 != 0
    ${if} ${Silent}
      StrCpy $yanRound 0
      ${do}
        IntOp $yanRound $yanRound + 1
        Push SHELL_CONTEXT
        Call uninstallOldVersion
        ${if} $R0 == 0
        ${orIf} $yanRound >= 2
          ${exitDo}
        ${endIf}
      ${loop}
    ${endIf}
    ${if} $R0 != 0
      !insertmacro yanKeepOld busy
    ${endIf}
  ${endIf}
!macroend
!endif

; 正在运行的 exe 打不开写权限，比起四五次 PowerShell 查进程快得多；打不开（含没有权限）就算占用，交给原流程处理
!macro yanExeBusy FILE
  ${if} $R8 == 0
  ${andIf} ${FileExists} "$INSTDIR\${FILE}"
    ClearErrors
    FileOpen $R7 "$INSTDIR\${FILE}" a
    ${if} ${Errors}
      StrCpy $R8 1
    ${else}
      FileClose $R7
    ${endIf}
  ${endIf}
!macroend

!macro customCheckAppRunning
  StrCpy $R8 1
  ${if} ${isUpdated}
    StrCpy $R9 0
    ; 没在运行的文件也写不了，是没有权限（装给所有用户时），等下去没有意义
    StrCpy $R8 0
    !insertmacro yanExeBusy "LICENSE.electron.txt"
    StrCpy $R6 $R8
    ; 最多等 3 秒让砚自己退完
    ${do}
      StrCpy $R8 0
      !insertmacro yanExeBusy "${APP_EXECUTABLE_FILENAME}"
      !insertmacro yanExeBusy "resources\search-tools\rg.exe"
      !insertmacro yanExeBusy "resources\search-tools\fd.exe"
      !insertmacro yanExeBusy "resources\app.asar.unpacked\node_modules\node-pty\build\Release\conpty\OpenConsole.exe"
      !insertmacro yanExeBusy "resources\app.asar.unpacked\node_modules\node-pty\prebuilds\win32-x64\conpty\OpenConsole.exe"
      !insertmacro yanExeBusy "resources\app.asar.unpacked\node_modules\node-pty\prebuilds\win32-x64\winpty-agent.exe"
      ${if} $R8 == 0
      ${orIf} $R9 >= 30
      ${orIf} $R6 != 0
        ${exitDo}
      ${endIf}
      IntOp $R9 $R9 + 1
      Sleep 100
    ${loop}
    ClearErrors
  ${endIf}
  ; 这几个宏在本文件之后才定义，到这里才能替换
  !include "${BUILD_RESOURCES_DIR}\find-running.nsh"
  ${if} $R8 != 0
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
  ${endIf}
  !ifndef BUILD_UNINSTALLER
    !include "${BUILD_RESOURCES_DIR}\fast-extract.nsh"
  !endif
!macroend
