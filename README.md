# SoloShell Launcher

The Windows launcher for the SoloShell game client (World of Warcraft 1.12). It keeps the client
up to date, signs you in, manages addons and optional mods, and starts the game.

This package holds the complete source of the launcher version in its folder name. The launcher
on https://soloshell.st is built from exactly this code.

## What the launcher talks to

| Where | What for |
|---|---|
| `https://soloshell.st/api/launcher` | news, the client's file list and files, the addon catalog and collection, the pack list, sign-in and one-time login tickets, the launcher's own updates |
| the git repositories the addon catalog names (GitHub today), or a git URL you add yourself | catalog addons, cloned and pulled with isomorphic-git |
| releases of `github.com/doitsujin/dxvk` | DXVK, only when you switch it on in the Mods tab; checked against a fixed SHA-256 |
| releases of `github.com/isfir/VanillaHelpers` | `VanillaHelpers.dll`, only with the HD pack; checked against a fixed SHA-256 |
| the hosts in `PACK_HOSTS` (`src/main/modules/packsCore.ts`) | the HD pack's files, only when you switch it on; each file is checked against the SHA-256 in the pack list |

- Links (website, Discord, news posts) open in your browser.
- The launcher's code has no analytics and no crash reporting.
- The server addresses are fixed at build time (`.env.public`). A public build refuses plain http
  and addresses on your own computer, both at build time (`electron.vite.config.ts`) and at run
  time (`src/main/server.ts`).

## What it trusts, and how it checks

Every list from the server that decides what lands on your PC comes with an Ed25519 signature
beside it (`<list>.sig`):
- the client's file list (every game file, `WoW.exe` and its DLLs among them)
- the update feeds of the installed launcher (`latest.yml`) and of the portable one
  (`portable.json`)
- the addon catalog (with our patches for catalog addons) and each collection addon's file list
- the pack list of the Mods tab (`pack-list.json`), which names every file of a pack with its
  SHA-256
- the graphics mod's offer

- The signatures are made on the build PC (`scripts/release-sign.mjs`). The private key is never
  on a server, so a server in someone else's hands cannot sign a list.
- The launcher carries the public keys (`src/main/modules/release-keys.json`) and uses a list only
  when its signature holds (`src/main/modules/signature.ts`). Otherwise it changes nothing and says
  so; the game you have stays playable.
- An update of the installed launcher is installed only when the installer has the version and
  SHA-512 the signed feed names (`src/main/modules/selfUpdateCheck.ts`).
- The portable launcher fetches its update itself and puts it in place only when it is the exe
  the signed `portable.json` names, by SHA-1 and SHA-512 (`src/main/modules/portableUpdate.ts`).
  Where it cannot write its own folder, it sends you to the download page instead.
- The unchanged `WoW.exe` that the game settings start from is taken from the server only when it
  is the one the signed file list names. Otherwise the launcher uses its local backup.
- `main` signs every release. `emergency` is kept offline and signs only a launcher that carries a
  new main key, should the main key ever be lost.
- Every file or folder name from the server is checked before it becomes a path
  (`src/main/modules/safePath.ts`): one plain name, no `..`, no drive, no device name. Nothing is
  written or deleted outside the folder it belongs to.
- The window runs in Chromium's sandbox with a Content Security Policy. The page reaches the rest
  of the launcher only through a fixed set of calls (`src/main/api`). Those calls check what the
  page sends on their own, as if the page were not to be trusted: addon folders must be plain
  names, the game folder a whole path, and Clean re-install empties only a folder whose `WoW.exe`
  is the game's.
- Known limit: the path checks look at the path itself, not at where a link inside the game folder
  (a symbolic link or junction) leads. Such a link can only be made by someone who can already
  write to your PC; the launcher never makes one. Many players move their `Data` folder to another
  drive that way, which keeps working.

To check a list yourself, download it and its `.sig`, for example
`https://soloshell.st/api/launcher/file/latest/manifest.json` and `.../manifest.json.sig`, then:

```
node scripts/release-sign.mjs verify manifest.json
```

## What it changes on your PC

**In the game folder you choose:**

- **Client files.** Before Play they are compared with the server's signed file list (SHA-1).
  Missing or changed files are downloaded. Files the list retires are deleted.
- **`WTF/Config.wtf`:** the realm list, the account name and the options of the Game settings
  tab.
- **`WoW.exe`:** the Game settings options that live in the exe, such as the render distance
  limit, field of view and camera distance.
  - Every write starts from the unchanged exe. Switching an option off writes the original bytes
    back.
  - With "More character macros" switched off again, macros above 18 are set aside in the WTF
    folder. They come back when the option is on again.
- **`Interface/AddOns`:** the addons you install, update or remove in the Addons tab.
- **Mods tab:** a pack or mod goes in when you switch it on and out when you switch it off.
- **`WDB`** (the game's cache) is removed before Play when that option is on in the settings.
- **Clean re-install** (settings) deletes the game folder's contents and downloads the client
  again. It keeps the launcher's own exe, the portable launcher's `.launcher` folder and fetched
  packs.

**Its own data:** `%APPDATA%\SoloShell Launcher`, or for the portable launcher the `.launcher`
folder next to the exe.
- `settings.json`, file lists and checksums, the pack list, and `session.bin`.
- Its log is in `%APPDATA%\SoloShell Launcher\logs`.

**Signing in is optional.**
- Your password goes only to the sign-in at soloshell.st (https) and is never stored.
- The launcher keeps the session token in `session.bin`, encrypted by Windows for your user account
  (Electron safeStorage, DPAPI).
- Play then asks the server for a one-time ticket that the game's login screen uses.

## Build it yourself

### With build.bat (the easy way)

You need 64-bit Windows 10 (version 1803 or later) or Windows 11 and an internet connection.
Nothing else: no Node.js, no C++ compiler, no Python, no administrator rights.

1. Download this package (`soloshell-launcher-source-<version>.zip`) from the download page on
   soloshell.st.
2. Right-click the ZIP and choose "Extract All...". A short path works best, for example
   `C:\soloshell-src`.
3. In the unpacked folder, double-click `build.bat`.
   - If Windows warns that the file comes from the internet, choose "More info" and then
     "Run anyway" (or "Run"). `build.bat` is plain text: open it in Notepad to read what it does
     first.
4. Wait until the window says "Done". The first build downloads about 310 MB and needs about
   1.5 GB of free disk space; on a fast connection it takes 3 minutes. Later builds reuse the
   downloads.
5. The launcher you built is in the folder `dist-public`:
   - `soloshell-launcher-portable-<version>.exe` runs as it is, without an installation.
   - `soloshell-launcher-setup-<version>.exe` installs it.

What `build.bat` does:
1. It downloads Node.js 22.23.5 from nodejs.org into the folder `.node` and checks the download
   against the SHA-256 written in `build.bat`. Nothing is installed on the computer: delete `.node`
   and it is gone. A Node.js that is already installed is not used, so every build runs on the
   same version.
2. `npm ci` installs the packages that `package-lock.json` names, with their exact versions and
   checksums, into `node_modules`.
3. `npm run dist:public` checks the types, builds the launcher and packs it with electron-builder.
   On its first run that downloads Electron and the tools for the installer.

If it stops with an error, the lines above the error say why, most often a lost internet
connection. Run `build.bat` again: it carries on with what is done. Lines that start with
`npm warn` are only warnings and do not stop the build.

### By hand

With Node.js 22 and npm installed, in this folder:

```
npm ci
npm run dist:public
```

- `npm run dist:public` runs the type check (`npm run typecheck`) first and stops on an error.
- `npm run build:public` alone builds only `out/`, the JavaScript the launcher runs.
- `resources/gfx` is not part of this package. It holds the Mods tab's graphics mod, which is not
  released for the public launcher.
- No package needs a C++ compiler or Python: nothing in it is native code that has to be compiled.

## Check a download against this source

The launcher runs the files of `out/` from `resources\app.asar` in its installation folder. To find
that folder, right-click the launcher's shortcut and choose "Open file location".

The commands below need Node.js. If none is installed, use the one `build.bat` fetched: open a
Command Prompt in this folder and run
`set PATH=%CD%\.node\node-v22.23.5-win-x64;%PATH%` first.

1. Build `out/` from this source (after `build.bat` it is there already):
   ```
   npm run build:public
   ```
2. Unpack the installed launcher's archive:
   ```
   npx @electron/asar extract "<installation folder>\resources\app.asar" asar-check
   ```
3. Compare the two (`git` comes with Git for Windows; any tool that compares folders works too):
   ```
   git diff --no-index asar-check/out out
   ```

The two should be identical. The download page on soloshell.st lists the SHA-256 of the launcher
downloads and of this package.

## Tests

The tests run on Node.js 22 against throwaway folders and local stand-in servers, never against the
real server. Example:

```
node --experimental-strip-types scripts/test-updater-run.mjs
```

The others work the same way:
- `test-signed-lists` (signatures and paths: what a server in someone else's hands could try)
- `test-updater-builtin`, `test-updater-downloads`
- `test-config`, `test-macro-slots`
- `test-addon-downloads`, `test-packs`, `test-gfx`

`test-macro-slots` checks its edits against an unchanged `WoW.exe` of the game client. That file is
not part of this package, so pass its path:

```
node --experimental-strip-types scripts/test-macro-slots.mjs --exe <path to WoW.exe>
```

## License

MIT, see `LICENSE`.
- The SoloShell name and logo, and the images in `build/` and `src/renderer/assets/`, are not
  covered by it.
- Third-party parts are listed in `THIRD-PARTY-NOTICES.md`.

World of Warcraft is a trademark of Blizzard Entertainment, Inc. SoloShell is not affiliated with
or endorsed by Blizzard Entertainment.
