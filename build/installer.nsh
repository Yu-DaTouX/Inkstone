; 欢迎页：与启动画面同一段动画（石框描出 → `>` → 光标呼吸）。
; 帧由 npm run installer:sidebar 生成到 build/installer-anim/，这里用 nsDialogs 定时器逐帧换图。
; 只有欢迎页在动；安装进度页保持 NSIS 默认。

!include nsDialogs.nsh
!include LogicLib.nsh
!include "${BUILD_RESOURCES_DIR}\fast-update.nsh"

!ifndef BUILD_UNINSTALLER

Var AnimBitmap
Var AnimImage
Var AnimFrame
Var AnimHold

; 卸载器编译轮不引用这些函数，整段放进 ifndef 避免「未引用」告警被当成错误
!macro customWelcomePage
  Page custom yanWelcomeCreate yanWelcomeLeave
!macroend

Function yanWelcomeCreate
  nsDialogs::Create 1044
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  SetCtlColors $0 "" "0xFFFFFF"

  InitPluginsDir
  SetOutPath "$PLUGINSDIR\anim"
  File "${BUILD_RESOURCES_DIR}\installer-anim\frame-*.bmp"

  ${NSD_CreateBitmap} 0 0 109u 193u ""
  Pop $AnimBitmap
  StrCpy $AnimFrame 0
  StrCpy $AnimHold 0
  Call yanWelcomeShowFrame

  ${NSD_CreateLabel} 120u 14u 175u 30u "欢迎使用 砚 · Inkstone"
  Pop $0
  SendMessage $0 ${WM_SETFONT} 0 0
  SetCtlColors $0 "0x252522" "0xFFFFFF"
  ${NSD_CreateLabel} 120u 52u 175u 60u "本向导将把砚安装到这台电脑。$\r$\n$\r$\n点击「下一步」继续。"
  Pop $0
  SetCtlColors $0 "0x252522" "0xFFFFFF"

  ${NSD_CreateTimer} yanWelcomeTick 90
  nsDialogs::Show
  ${NSD_KillTimer} yanWelcomeTick
  ${If} $AnimImage != ""
    System::Call 'gdi32::DeleteObject(p $AnimImage)'
  ${EndIf}
FunctionEnd

; 帧序：0–11 描画，之后在 12（光标淡）与 11（光标亮）之间呼吸，每帧停 5 拍
Function yanWelcomeTick
  ${If} $AnimFrame < 11
    IntOp $AnimFrame $AnimFrame + 1
  ${Else}
    IntOp $AnimHold $AnimHold + 1
    ${If} $AnimHold >= 5
      StrCpy $AnimHold 0
      ${If} $AnimFrame == 11
        StrCpy $AnimFrame 12
      ${Else}
        StrCpy $AnimFrame 11
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Call yanWelcomeShowFrame
FunctionEnd

Function yanWelcomeShowFrame
  ${If} $AnimFrame < 10
    StrCpy $0 "0$AnimFrame"
  ${Else}
    StrCpy $0 "$AnimFrame"
  ${EndIf}
  ; LR_LOADFROMFILE|LR_CREATEDIBSECTION = 0x2010，IMAGE_BITMAP = 0
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\anim\frame-$0.bmp", i 0, i 0, i 0, i 0x2010) p .r1'
  SendMessage $AnimBitmap ${STM_SETIMAGE} ${IMAGE_BITMAP} $1 $2
  ${If} $AnimImage != ""
  ${AndIf} $2 != 0
    System::Call 'gdi32::DeleteObject(p $2)'
  ${EndIf}
  StrCpy $AnimImage $1
FunctionEnd

Function yanWelcomeLeave
FunctionEnd

!endif

!ifdef BUILD_UNINSTALLER

Var YanPurgeTitle
Var YanPurgeBody
Var YanPurgeBoxLabel
Var YanPurgeHint
Var YanPurgeAsk
Var YanPurgeFail
Var YanPurgeBox
Var YanPurgeConfirm

!macro customUnWelcomePage
  UninstPage custom un.yanUnWelcomeCreate un.yanUnWelcomeLeave
!macroend

Function un.yanUnWelcomeCreate
  StrCpy $YanPurgeConfirm 0
  ${If} $LANGUAGE == 1033
    StrCpy $YanPurgeTitle "Uninstall Inkstone"
    StrCpy $YanPurgeBody "Inkstone will be removed from this computer: the program folder, shortcuts and the inkstone:// link."
    StrCpy $YanPurgeBoxLabel "Also delete local data (chats, attachments, sign-ins)"
    StrCpy $YanPurgeHint "Deletes $APPDATA\yan-desktop (window state and built-in browser sign-ins), $LOCALAPPDATA\yan-desktop-updater and $PROFILE\.inkstone (chats, attachments, checkpoints, skills, plugins and model logins). Data moved to another drive is deleted there. Standalone pi CLI data in $PROFILE\.pi\agent is NOT touched. This cannot be undone."
    StrCpy $YanPurgeAsk "Delete all local Inkstone data?$\r$\n$\r$\nChats, attachments, checkpoints and sign-ins will be erased permanently (standalone pi CLI data in .pi\agent is kept).$\r$\n$\r$\nYes deletes the data. No keeps it and only removes the program."
    StrCpy $YanPurgeFail "Some local data could not be deleted. You can remove it by hand. Details:"
  ${Else}
    StrCpy $YanPurgeTitle "卸载 砚 · Inkstone"
    StrCpy $YanPurgeBody "即将从这台电脑卸载砚：程序目录、快捷方式和 inkstone:// 链接会被删除。"
    StrCpy $YanPurgeBoxLabel "同时删除本机数据（会话、附件、登录信息）"
    StrCpy $YanPurgeHint "会删除 $APPDATA\yan-desktop（窗口状态与内置浏览器登录态）、$LOCALAPPDATA\yan-desktop-updater 和 $PROFILE\.inkstone（会话记录、附件、检查点、技能、插件与模型登录）。迁移过数据位置的，会删除迁移后的目录。不会影响独立的 pi 命令行数据（$PROFILE\.pi\agent）。删除后无法恢复。"
    StrCpy $YanPurgeAsk "确定要删除本机数据吗？$\r$\n$\r$\n会话记录、附件、检查点和登录信息都会被永久删除，无法恢复（独立的 pi 命令行数据会保留）。$\r$\n$\r$\n选择「是」删除数据，选择「否」保留数据，只卸载程序。"
    StrCpy $YanPurgeFail "部分本机数据未能删除，可以手动清理。详情："
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 12u "$YanPurgeTitle"
  Pop $0
  ${NSD_CreateLabel} 0 18u 100% 24u "$YanPurgeBody"
  Pop $0
  ${NSD_CreateCheckbox} 0 48u 100% 12u "$YanPurgeBoxLabel"
  Pop $YanPurgeBox
  ${NSD_CreateLabel} 0 64u 100% 74u "$YanPurgeHint"
  Pop $0

  nsDialogs::Show
FunctionEnd

Function un.yanUnWelcomeLeave
  ${NSD_GetState} $YanPurgeBox $0
  ${If} $0 == ${BST_CHECKED}
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$YanPurgeAsk" IDYES yanPurgeYes
    StrCpy $YanPurgeConfirm 0
    Goto yanPurgeDone
    yanPurgeYes:
    StrCpy $YanPurgeConfirm 1
    yanPurgeDone:
  ${EndIf}
FunctionEnd

!endif

; YanSwap 告诉下一版安装器：这一版的卸载程序不占临时目录的空间
!macro customInstall
  WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" YanSwap 1
  RMDir /r "$INSTDIR.yan-old"
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; 更新中途断电或被杀时留下的暂存夹
    RMDir /r "$INSTDIR.yan-new"
    RMDir /r "$INSTDIR.yan-old"
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${if} $0 == '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\"'
    ${orIf} $0 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    ${endIf}
    ReadRegStr $1 HKCU "Software\Classes\inkstone\shell\open\command" ""
    ${if} $1 == '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\"'
    ${orIf} $1 == "$INSTDIR\${APP_EXECUTABLE_FILENAME} $\"%1$\""
      DeleteRegKey HKCU "Software\Classes\inkstone"
      DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\app.inkstone.browser_bridge"
      DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\app.inkstone.browser_bridge"
      DeleteRegKey HKCU "Software\Mozilla\NativeMessagingHosts\app.inkstone.browser_bridge"
    ${endIf}
!ifdef BUILD_UNINSTALLER
    ${if} $YanPurgeConfirm == 1
      DetailPrint "Deleting local data..."
      System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", w "1")'
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\resources\purge-data.mjs" "--log=$TEMP\inkstone-uninstall-data.log"' $0
      System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", i 0)'
      ${if} $0 != 0
        MessageBox MB_OK|MB_ICONEXCLAMATION "$YanPurgeFail$\r$\n$TEMP\inkstone-uninstall-data.log"
      ${endIf}
    ${endIf}
!endif
  ${endIf}
!macroend
