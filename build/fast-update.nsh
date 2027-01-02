; 更新时让安装器少等：由 installer.nsh 引入，只改「等程序退出」和「落盘」两步，失败一律退回 electron-builder 原来的做法。

!include "getProcessInfo.nsh"
Var pid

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
  ${if} $R8 != 0
    !insertmacro IS_POWERSHELL_AVAILABLE
    !insertmacro _CHECK_APP_RUNNING
  ${endIf}
  ; electron-builder 的解压宏在本文件之后才定义，到这里才能替换
  !ifndef BUILD_UNINSTALLER
    !include "${BUILD_RESOURCES_DIR}\fast-extract.nsh"
  !endif
!macroend
