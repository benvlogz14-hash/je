// The vault's check: POST /vault/open with the three dial numbers and the two passwords.
// It runs on Netlify's servers, never in the browser. The answer is compared with the slow, salted hash
// in the VAULT_SALT / VAULT_HASH / VAULT_KEY environment variables (see tools/vault-setup.html), and a
// right answer gets an 8-hour "vault is open" cookie that the edge (netlify/edge-functions/vault-gate.js)
// checks before it serves anything under /admin/. All the logic is in lib/vault-core.mjs.
//
// Wrong tries are counted per connection in Netlify Blobs (the @netlify/blobs package in package.json, which
// Netlify installs on deploy), so the count is shared by every server. Without Blobs (on a computer, or if
// Blobs is briefly down) the count is kept in this server's memory instead.
import { handleOpen, memoryStore, withBackup } from '../../lib/vault-core.mjs';

const memory = memoryStore();
let warned = false;
const warn = (e) => {
  if (warned) return;
  warned = true;
  console.warn('Vault: Netlify Blobs is not available, so wrong tries are counted in memory for now.', e && e.message);
};

async function sharedStore() {
  try {
    const { getStore } = await import('@netlify/blobs');
    return getStore({ name: 'zspan-vault', consistency: 'strong' });
  } catch (e) {
    warn(e);
    return null;
  }
}

export default async (request, context) => {
  if (!globalThis.crypto || !globalThis.crypto.subtle) globalThis.crypto = (await import('node:crypto')).webcrypto; // Node 18
  const env = (name) => (globalThis.Netlify && globalThis.Netlify.env ? globalThis.Netlify.env.get(name) : undefined) ?? process.env[name];
  return handleOpen(request, { env, ip: context && context.ip, store: withBackup(await sharedStore(), memory, warn) });
};

export const config = { path: '/vault/open', method: 'POST' };
