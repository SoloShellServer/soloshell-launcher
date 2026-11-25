import keys from './release-keys.json';

/**
 * The public keys whose signatures this launcher accepts (scripts/release-sign.mjs makes and uses
 * the private ones, on the build PC only). `main` signs every release; `emergency` stays offline and
 * signs only the launcher that brings a new main key, should the main key be lost or leaked.
 */
export type ReleaseKey = { id: string; role: string; ed25519: string };

export const RELEASE_KEYS: readonly ReleaseKey[] = keys.keys;
