; 原来先解压到临时目录，再把约 500 MB 整份复制进安装目录；改为解压到安装目录旁边的暂存夹，再改名到位。
; 由 fast-update.nsh 在 electron-builder 的宏都定义好以后引入，这里才能替换它们。

; 有旧版时，在卸掉旧版之前就写出并解压新版，核对完整才往下走：磁盘写满、被拦截、中途被杀时旧版还在。
!macro yanStageNew
  StrCpy $yanStage ""
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ; 安装包里的压缩数据先写到临时目录，约 180 MB
    StrCpy $R2 250
    ${GetRoot} "$PLUGINSDIR" $R0
    ${GetRoot} "$INSTDIR" $R1
    ReadRegStr $R3 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" YanSwap
    ${if} $R3 != 1
    ${andIf} $R0 != $R1
      ; 更早的版本卸载时会把自己整份搬到临时目录（见 customRemoveFiles），跨盘就得放得下
      ${GetSize} "$INSTDIR" "/S=0M" $0 $1 $2
      IntOp $R2 $R2 + $0
    ${endIf}
    ${DriveSpace} "$R0\" "/D=F /S=M" $R1
    ${if} $R1 != ""
    ${andIf} $R1 < $R2
      !insertmacro yanKeepOld space
    ${endIf}
    !insertmacro yanPayload

    ${GetRoot} "$INSTDIR" $R0
    ${DriveSpace} "$R0\" "/D=F /S=M" $R1
    ; 查不到剩余空间（比如网络盘）就当够用，后面还会核对解压结果
    ${if} $R1 == ""
    ${orIf} $R1 > ${YAN_SPACE_MB}
      StrCpy $yanStage "$INSTDIR.yan-new"
      RMDir /r "$yanStage"
      ClearErrors
      CreateDirectory "$yanStage"
      ${if} ${Errors}
        StrCpy $yanStage ""
        ClearErrors
      ${else}
        SetOutPath "$yanStage"
        Nsis7z::Extract "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
        SetOutPath "$PLUGINSDIR"
        ; 写不进去时 Nsis7z 不报错，只会少文件。留 10 MB 余量：安全软件单独隔离掉一个小工具时不该永远装不上
        ${GetSize} "$yanStage" "/S=0K" $0 $1 $2
        IntOp $0 $0 + 10240
        ${if} $0 < ${APP_64_UNPACKED_SIZE}
        ${orIfNot} ${FileExists} "$yanStage\${APP_EXECUTABLE_FILENAME}"
        ${orIfNot} ${FileExists} "$yanStage\resources\app.asar"
          !insertmacro yanKeepOld unpack
        ${endIf}
      ${endIf}
    ${else}
      ; 放不下两份时只能先卸旧版再解压；连这样也不够就不动旧版
      ${GetSize} "$INSTDIR" "/S=0M" $0 $1 $2
      IntOp $0 $0 + $R1
      ${if} $0 < ${YAN_NEED_MB}
        !insertmacro yanKeepOld space
      ${endIf}
    ${endIf}
  ${endIf}
!macroend

!macro yanPayload
  !ifdef COMPRESS
    SetCompress off
  !endif
  File "/oname=$PLUGINSDIR\app-64.${COMPRESSION_METHOD}" "${APP_64}"
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
!macroend

; 装给所有用户时由提权后的那个安装器进程来卸旧版，它不经过 CHECK_APP_RUNNING，所以挂在卸载这一步上
!macroundef uninstallOldVersion
!macro uninstallOldVersion ROOT_KEY
  !if "${ROOT_KEY}" == "SHELL_CONTEXT"
    !insertmacro yanStageNew
  !endif
  Push "${ROOT_KEY}"
  Call uninstallOldVersion
!macroend

!macroundef x64_app_files
!macro x64_app_files
  ${ifNot} ${FileExists} "$PLUGINSDIR\app-64.${COMPRESSION_METHOD}"
    !insertmacro yanPayload
  ${endIf}
!macroend

!macroundef extractUsing7za
!macro extractUsing7za FILE
  Push $OUTDIR
  ${if} $yanStage == ""
    StrCpy $yanStage "$INSTDIR\.yan-new"
    RMDir /r "$yanStage"
    CreateDirectory "$yanStage"
    SetOutPath "$yanStage"
    Nsis7z::Extract "${FILE}"
  ${endIf}
  Pop $R0
  SetOutPath $R0

  StrCpy $yanMoveFailed 0
  Push "$yanStage"
  Push "$OUTDIR"
  Call yanMoveInto
  ${GetSize} "$yanStage" "/S=0K" $0 $1 $2

  ; 目标里有换不掉的旧文件：剩下的照原来的办法复制并重试
  ${if} $yanMoveFailed == 1
  ${orIf} $1 > 0
    StrCpy $R1 0
    ${do}
      IntOp $R1 $R1 + 1
      ClearErrors
      CopyFiles /SILENT "$yanStage\*" $OUTDIR
      ${ifNot} ${Errors}
        ${exitDo}
      ${endIf}
      DetailPrint `Can't modify "${PRODUCT_NAME}"'s files.`
      ${if} $R1 < 5
        Sleep 1000
      ${else}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDRETRY IDRETRY +2
        Quit
        RMDir /r "$yanStage"
        Nsis7z::Extract "${FILE}"
        ${exitDo}
      ${endIf}
    ${loop}
  ${endIf}
  RMDir /r "$yanStage"
  ClearErrors
!macroend
