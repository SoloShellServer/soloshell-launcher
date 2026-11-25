// A throwaway Ed25519 key for the tests: they sign what their fake server sends with it, and bundle
// the launcher's code with `stub` in place of src/main/modules/releaseKeys.ts. No test touches
// the real keys (scripts/release-sign.mjs).
//
//   import { testKeys } from './test-keys.mjs';
//   const keys = testKeys();
//   stubs['./releaseKeys'] = keys.stub;      the esbuild stub the launcher's modules import
//   keys.sign(bytes)                         the text of a .sig file for these bytes
import crypto from 'node:crypto';

export const testKeys = () => {
  const pair = crypto.generateKeyPairSync('ed25519');
  const raw = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x, 'base64url');
  const id = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
  return {
    id,
    stub: `export const RELEASE_KEYS = ${JSON.stringify([{ id, role: 'test', ed25519: raw.toString('base64') }])};`,
    sign: data => JSON.stringify({ v: 1, key: id, sig: crypto.sign(null, Buffer.from(data), pair.privateKey).toString('base64') }),
  };
};
