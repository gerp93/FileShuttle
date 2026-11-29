; Extra pages and steps for the Windows installer (electron-builder picks this file up from build/).
;
; What it adds, in the owner's words (docs/plans/worker-only-hub.md, "Pairing a new worker"):
;   - a page that asks for the hub address, the pairing code, this computer's name, the first folder the worker may use
;     (and read-only / read-write / deletes for it), and a tick box "Also install the File Shuttle app";
;   - after the files are copied, the app is started once with --pair so it pairs, allows those folders and starts at login.
; Nothing is allowed by default. A computer that is already paired is never asked and never re-paired by the installer, and an
; automatic update (silent) changes none of this.
;
; The same answers can be given on the command line for a scripted install:
;   FileShuttle-Setup.exe /S --hub=<address> --code=<code> [--name=<name>] [--folder=<path>] [--folder-mode=0|1|2] [--app=0|1]
; (folder-mode: 0 read only, 1 read-write, 2 read-write with deletes; app=0 installs the worker without the app window).


!macro customInit
  ${StdUtils.GetParameter} $FsHub "hub" ""
  ${StdUtils.GetParameter} $FsCode "code" ""
  ${StdUtils.GetParameter} $FsName "name" ""
  ${StdUtils.GetParameter} $FsFolder "folder" ""
  ${StdUtils.GetParameter} $FsMode "folder-mode" "0"
  ${StdUtils.GetParameter} $FsApp "app" ""
  ${If} $FsName == ""
    ReadEnvStr $FsName COMPUTERNAME
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  !include LogicLib.nsh
  !include nsDialogs.nsh
  Var /GLOBAL FsHub
  Var /GLOBAL FsCode
  Var /GLOBAL FsName
  Var /GLOBAL FsFolder
  Var /GLOBAL FsMode
  Var /GLOBAL FsApp
  Var /GLOBAL FsHubCtl
  Var /GLOBAL FsCodeCtl
  Var /GLOBAL FsNameCtl
  Var /GLOBAL FsFolderCtl
  Var /GLOBAL FsModeCtl
  Var /GLOBAL FsAppCtl
  Page custom FsPairPageCreate FsPairPageLeave

  ; $0 = "1" when this computer already has a hub pairing (worker.json names a worker id).
  Function FsIsPaired
    StrCpy $0 "0"
    ReadEnvStr $4 APPDATA
    ClearErrors
    FileOpen $1 "$4\FileShuttle\hub-link\worker.json" r
    IfErrors fsPairedDone
    fsPairedLoop:
      FileRead $1 $2
      IfErrors fsPairedClose
      ${StrContains} $3 "workerId" $2
      ${If} $3 != ""
        StrCpy $0 "1"
        Goto fsPairedClose
      ${EndIf}
      Goto fsPairedLoop
    fsPairedClose:
      FileClose $1
    fsPairedDone:
  FunctionEnd

  Function FsPairPageCreate
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    ${If} ${Silent}
      Abort
    ${EndIf}
    Call FsIsPaired
    ${If} $0 == "1"
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "Connect this computer to your hub" "File Shuttle works for a hub on another computer. You can also skip this and pair later from the tray icon."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 10u "Hub address (for example https://hub.example.ts.net:8765)"
    Pop $0
    ${NSD_CreateText} 0 10u 100% 12u "$FsHub"
    Pop $FsHubCtl

    ${NSD_CreateLabel} 0 26u 48% 10u "Pairing code from the hub"
    Pop $0
    ${NSD_CreateText} 0 36u 48% 12u "$FsCode"
    Pop $FsCodeCtl
    ${NSD_CreateLabel} 52% 26u 48% 10u "Name of this computer"
    Pop $0
    ${NSD_CreateText} 52% 36u 48% 12u "$FsName"
    Pop $FsNameCtl

    ${NSD_CreateLabel} 0 52u 100% 10u "First folder this computer may use (optional; nothing is allowed unless you add it)"
    Pop $0
    ${NSD_CreateText} 0 62u 64% 12u "$FsFolder"
    Pop $FsFolderCtl
    ${NSD_CreateDropList} 66% 62u 34% 60u ""
    Pop $FsModeCtl
    ${NSD_CB_AddString} $FsModeCtl "Read only"
    ${NSD_CB_AddString} $FsModeCtl "Read and write"
    ${NSD_CB_AddString} $FsModeCtl "Read, write, delete"
    SendMessage $FsModeCtl ${CB_SETCURSEL} $FsMode 0

    ${NSD_CreateCheckbox} 0 84u 100% 12u "Also install the File Shuttle app (a window onto the hub, opened from the Start menu)"
    Pop $FsAppCtl
    ${If} $FsApp != "0"
      ${NSD_Check} $FsAppCtl
    ${EndIf}

    ${NSD_CreateLabel} 0 102u 100% 30u "Leave the hub address and the code empty to pair later (tray icon, Pair with a hub). The worker always starts when you sign in to Windows. After pairing, the hub page opens so you can add a passkey for this computer."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function FsPairPageLeave
    ${NSD_GetText} $FsHubCtl $FsHub
    ${NSD_GetText} $FsCodeCtl $FsCode
    ${NSD_GetText} $FsNameCtl $FsName
    ${NSD_GetText} $FsFolderCtl $FsFolder
    SendMessage $FsModeCtl ${CB_GETCURSEL} 0 0 $FsMode
    ${NSD_GetState} $FsAppCtl $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $FsApp "1"
    ${Else}
      StrCpy $FsApp "0"
    ${EndIf}

    ; The text goes onto a command line in quotes: a quote or a bar inside it would change what is asked.
    ${StrContains} $0 '"' "$FsHub$FsCode$FsName$FsFolder"
    ${If} $0 != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "Quotation marks cannot be used in these fields."
      Abort
    ${EndIf}
    ${StrContains} $0 "|" "$FsFolder"
    ${If} $0 != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "A folder path cannot contain a vertical bar."
      Abort
    ${EndIf}
    ${If} $FsHub != ""
    ${AndIf} $FsCode == ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "Enter the pairing code from the hub too (or clear the hub address to pair later)."
      Abort
    ${EndIf}
    ${If} $FsHub == ""
    ${AndIf} $FsCode != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "Enter the hub address too (or clear the code to pair later)."
      Abort
    ${EndIf}
    ${If} $FsHub != ""
      StrCpy $0 $FsHub 8
      StrCpy $1 $FsHub 7
      ${If} $0 != "https://"
      ${AndIf} $1 != "http://"
        MessageBox MB_OK|MB_ICONEXCLAMATION "The hub address must start with https://"
        Abort
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

!macro customInstall
  ReadEnvStr $R9 APPDATA

  ; The "Also install the File Shuttle app" box. Unticked: a flag file the app reads (no window is ever made) and no
  ; Start menu or desktop shortcut. Ticked: the flag goes away. Silent updates change nothing here (but keep it unticked).
  ${If} $FsApp == "0"
    CreateDirectory "$R9\FileShuttle"
    FileOpen $R8 "$R9\FileShuttle\headless.flag" w
    FileWrite $R8 "Installed without the File Shuttle app window. Delete this file to get the window back.$\r$\n"
    FileClose $R8
  ${ElseIf} $FsApp == "1"
    Delete "$R9\FileShuttle\headless.flag"
  ${EndIf}
  ${If} ${FileExists} "$R9\FileShuttle\headless.flag"
    Delete "$newStartMenuLink"
    Delete "$newDesktopLink"
    StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${EndIf}

  ; Start the app (as the signed-in user, not elevated): paired when asked to, and set to start at login. A silent install
  ; with no pairing request is an update, which relaunches the app by itself.
  StrCpy $R7 ""
  ${If} $FsHub != ""
  ${AndIf} $FsCode != ""
    StrCpy $R7 '--pair --pair-hub="$FsHub" --pair-code="$FsCode"'
    ${If} $FsName != ""
      StrCpy $R7 '$R7 --pair-name="$FsName"'
    ${EndIf}
    ${If} $FsFolder != ""
      ${If} $FsMode == "2"
        StrCpy $R6 "deletes"
      ${ElseIf} $FsMode == "1"
        StrCpy $R6 "read-write"
      ${Else}
        StrCpy $R6 "read"
      ${EndIf}
      StrCpy $R7 '$R7 --pair-allow="$FsFolder|$R6"'
    ${EndIf}
  ${EndIf}
  ${If} $R7 != ""
  ${OrIfNot} ${Silent}
    StrCpy $R7 '$R7 --start-at-login'
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "$R7"
  ${EndIf}
!macroend
