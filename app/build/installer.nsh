!macro customUnInstall
  ; An update runs the old uninstaller too. Only a real uninstall may undo the user's setup.
  ${ifNot} ${isUpdated}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --uninstall'
    ; Its helper processes outlive it for a moment and keep files in use. Once the program itself
    ; can be deleted they are gone. Give up after 15 seconds.
    StrCpy $R5 0
    ${Do}
      Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ${ExitDo}
      ${EndIf}
      Sleep 250
      IntOp $R5 $R5 + 1
    ${LoopUntil} $R5 >= 60
    RMDir /r "$LOCALAPPDATA\WinAiTools\overlay"
    RMDir /r "$LOCALAPPDATA\WinAiTools\profile"
    Delete "$LOCALAPPDATA\WinAiTools\settings.json"
    Delete "$LOCALAPPDATA\WinAiTools\overlay.log"
    RMDir "$LOCALAPPDATA\WinAiTools"
  ${endIf}
!macroend
