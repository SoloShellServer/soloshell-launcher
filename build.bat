@echo off
rem Builds the SoloShell launcher from this source package. Double-click it.
rem
rem   1. Node.js 22.23.5 (64-bit, about 35 MB) from nodejs.org into the folder .node beside this file,
rem      checked against the SHA-256 below. Nothing is installed on the computer and no administrator
rem      rights are needed: delete .node and it is gone. A Node.js installed on the computer is not
rem      used, so every build runs on the same one.
rem   2. npm ci: the packages that package-lock.json names, into node_modules.
rem   3. npm run dist:public: type check, build and pack. The launcher lands in dist-public.
rem
rem   build.bat              builds, then waits for a key
rem   build.bat --no-pause   the same without waiting at the end
rem
rem It needs 64-bit Windows 10 (version 1803 or later) or Windows 11 and an internet connection.
rem It writes into this folder and into the download caches of npm and Electron in %LOCALAPPDATA%.
setlocal EnableExtensions DisableDelayedExpansion
set "NODE_VERSION=22.23.5"
set "NODE_SHA256=4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3"
set "NODE_NAME=node-v%NODE_VERSION%-win-x64"
set "RC=1"

pushd "%~dp0"
if errorlevel 1 goto :not_unpacked
if not exist "package.json" goto :not_unpacked
if not exist "src\main" goto :not_unpacked

set "ARCH=%PROCESSOR_ARCHITECTURE%"
if defined PROCESSOR_ARCHITEW6432 set "ARCH=%PROCESSOR_ARCHITEW6432%"
if /i "%ARCH%"=="AMD64" goto :arch_ok
if /i "%ARCH%"=="ARM64" goto :arch_ok
goto :not_64bit
:arch_ok

set "NODE_DIR=%CD%\.node\%NODE_NAME%"
if exist "%NODE_DIR%\node.exe" goto :have_node

where curl.exe >nul 2>&1
if errorlevel 1 goto :no_tools
where tar.exe >nul 2>&1
if errorlevel 1 goto :no_tools

echo [1/3] Downloading Node.js %NODE_VERSION% from nodejs.org (about 35 MB) ...
if not exist ".node" mkdir ".node"
set "NODE_ZIP=%CD%\.node\%NODE_NAME%.zip"
curl.exe -fL --retry 3 --retry-delay 2 -o "%NODE_ZIP%" "https://nodejs.org/dist/v%NODE_VERSION%/%NODE_NAME%.zip"
if errorlevel 1 goto :download_failed

rem the SHA-256 of the download: PowerShell's Get-FileHash, else certutil (its second line)
set "GOT="
for /f "usebackq delims=" %%H in (`powershell.exe -NoProfile -NonInteractive -Command "(Get-FileHash -Algorithm SHA256 -LiteralPath $env:NODE_ZIP).Hash" 2^>nul`) do set "GOT=%%H"
if not defined GOT for /f "skip=1 delims=" %%H in ('certutil.exe -hashfile "%NODE_ZIP%" SHA256') do if not defined GOT set "GOT=%%H"
if defined GOT set "GOT=%GOT: =%"
if /i not "%GOT%"=="%NODE_SHA256%" goto :bad_hash
echo       SHA-256 checked: %NODE_SHA256%

tar.exe -xf "%NODE_ZIP%" -C ".node"
if errorlevel 1 goto :fail
del "%NODE_ZIP%"
if not exist "%NODE_DIR%\node.exe" goto :fail
goto :node_ready

:have_node
echo [1/3] Node.js %NODE_VERSION% is there already (folder .node)
:node_ready

set "PATH=%NODE_DIR%;%PATH%"
set "NPM_CONFIG_UPDATE_NOTIFIER=false"
rem only "npm run dev" starts that Electron; packing fetches its own copy
set "ELECTRON_SKIP_BINARY_DOWNLOAD=1"

rem Work in the folder's real path: the build (Vite) stops when this folder was reached by another
rem one, such as a short 8.3 name (C:\Users\JOHNSM~1), a junction or a subst drive.
set "REAL="
for /f "usebackq delims=" %%P in (`node -p "require('fs').realpathSync.native('.')"`) do set "REAL=%%P"
if not defined REAL goto :path_ok
if /i "%REAL%"=="%CD%" goto :path_ok
if not "%REAL:~1,1%"==":" goto :path_ok
echo       working in "%REAL%"
cd /d "%REAL%"
:path_ok

echo.
echo [2/3] Installing the packages (npm ci) ...
call "%NODE_DIR%\npm.cmd" ci --no-audit --no-fund
if errorlevel 1 goto :fail

echo.
echo [3/3] Building the launcher (npm run dist:public) ...
call "%NODE_DIR%\npm.cmd" run dist:public
if errorlevel 1 goto :fail

echo.
echo Done. The launcher you built is in the folder dist-public:
for %%F in ("dist-public\*.exe") do echo   %%~nxF
set "RC=0"
goto :end

:not_unpacked
echo.
echo build.bat has to run in the unpacked source folder, beside package.json.
echo Unpack the whole ZIP first (right-click it, "Extract All..."), then double-click
echo build.bat in the unpacked folder.
goto :end

:not_64bit
echo.
echo This needs 64-bit Windows 10 or 11 (this one reports %ARCH%).
goto :end

:no_tools
echo.
echo curl.exe or tar.exe is missing. Both come with Windows 10 from version 1803 and with Windows 11.
echo Update Windows, or install Node.js 22 yourself and build by hand (README.md, "Build it yourself").
goto :end

:download_failed
if exist "%NODE_ZIP%" del "%NODE_ZIP%"
echo.
echo The download of Node.js failed. Check the internet connection and run build.bat again.
goto :end

:bad_hash
if exist "%NODE_ZIP%" del "%NODE_ZIP%"
echo.
echo The downloaded Node.js is not the expected file:
echo   expected SHA-256  %NODE_SHA256%
echo   downloaded        %GOT%
echo It was deleted. Run build.bat again. If this repeats, something between this computer and
echo nodejs.org changes the download: do not build with it.
goto :end

:fail
echo.
echo The build stopped with an error: the lines above say why. Run build.bat again, it carries on
echo with what is done already.
goto :end

:end
popd
if /i not "%~1"=="--no-pause" pause
endlocal & exit /b %RC%
