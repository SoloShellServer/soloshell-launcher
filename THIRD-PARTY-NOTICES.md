# Third-party notices

## vanilla-tweaks

The file offsets and values of the WoW.exe options in `src/main/modules/exePatches.ts` come from
vanilla-tweaks, https://github.com/brndd/vanilla-tweaks. That covers the large-address flag,
render distance, field of view, frill distance, nameplate range, camera distance, background
sound, auto-loot and the camera-skip fix.

MIT License

Copyright (c) 2022 brndd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Fonts

The launcher's typefaces come from these npm packages (Fontsource). They are licensed under the
SIL Open Font License, Version 1.1 (https://openfontlicense.org):

- Bricolage Grotesque (`@fontsource-variable/bricolage-grotesque`): Copyright 2022 The Bricolage
  Grotesque Project Authors (https://github.com/ateliertriay/bricolage)
- Figtree (`@fontsource/figtree`): Copyright 2022 The Figtree Project Authors
  (https://github.com/erikdkennedy/figtree)
- IBM Plex Mono (`@fontsource/ibm-plex-mono`): Copyright 2017 IBM Corp.

Each package carries the full license text in `node_modules`.

## npm packages

`npm ci` installs everything else the launcher is built from, as listed in `package.json` and
`package-lock.json`. Each package carries its own license in `node_modules/<package>`.

## Trademarks

- World of Warcraft is a trademark of Blizzard Entertainment, Inc.
- The Discord logo in `src/renderer/components/TopBar.tsx` is a trademark of Discord Inc. It only
  links to our Discord server.

SoloShell is not affiliated with or endorsed by either company.
