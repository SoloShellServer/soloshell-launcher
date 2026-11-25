// Holds a file open the way a Windows program does that allows no sharing (a virus scanner looking
// at a fresh file, a tool reading an MPQ): libuv's UV_FS_O_EXLOCK (0x10000000) opens it with share
// mode 0, so a rename of or over it, and every other open, is refused - EPERM or EBUSY - until the
// handle is closed. Checked 2026-10-27 on Node 22.17.1 and on Electron 27's Node 18.17.1. The flag
// does nothing elsewhere, so the tests that need it run on Windows only.
//
//   import { CAN_HOLD, hold } from './hold-open.mjs'
//   const release = hold(file)   // later: release(), as often as you like
import fs from 'node:fs';

export const CAN_HOLD = process.platform === 'win32';

export const hold = file => {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | 0x10000000);
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    fs.closeSync(fd);
  };
};
