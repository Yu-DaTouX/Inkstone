; 原来先解压到临时目录，再把约 500 MB 整份复制进安装目录；改为直接解压到安装目录里的暂存夹，再改名到位。
!macroundef extractUsing7za
!macro extractUsing7za FILE
  Push $OUTDIR
  StrCpy $R2 "$INSTDIR\.yan-new"
  RMDir /r "$R2"
  CreateDirectory "$R2"
  ClearErrors
  SetOutPath "$R2"
  Nsis7z::Extract "${FILE}"
  Pop $R0
  SetOutPath $R0

  ClearErrors
  FindFirst $R3 $R4 "$R2\*.*"
  ${doUntil} $R4 == ""
    ${if} $R4 != "."
    ${andIf} $R4 != ".."
      Rename "$R2\$R4" "$OUTDIR\$R4"
      ${if} ${Errors}
        ${exitDo}
      ${endIf}
    ${endIf}
    FindNext $R3 $R4
    ${if} ${Errors}
      ClearErrors
      StrCpy $R4 ""
    ${endIf}
  ${loop}
  ${if} $R4 == ""
    StrCpy $R5 0
  ${else}
    StrCpy $R5 1
  ${endIf}
  FindClose $R3

  ; 目标里还有没清掉的旧文件时改名会失败：剩下的照原来的办法复制并重试
  ${if} $R5 == 1
    StrCpy $R1 0
    ${do}
      IntOp $R1 $R1 + 1
      ClearErrors
      CopyFiles /SILENT "$R2\*" $OUTDIR
      ${ifNot} ${Errors}
        ${exitDo}
      ${endIf}
      DetailPrint `Can't modify "${PRODUCT_NAME}"'s files.`
      ${if} $R1 < 5
        Sleep 1000
      ${else}
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDRETRY IDRETRY +2
        Quit
        RMDir /r "$R2"
        Nsis7z::Extract "${FILE}"
        ${exitDo}
      ${endIf}
    ${loop}
  ${endIf}
  RMDir /r "$R2"
  ClearErrors
!macroend
