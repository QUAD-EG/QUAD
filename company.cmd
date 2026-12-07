@echo off
rem Opens Claude Code for the QUAD company (uses your Claude login; ignores the local proxy settings).
cd /d "%~dp0"
call claude.cmd --settings "%~dp0office\chat-settings.json" %*
