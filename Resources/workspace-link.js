'use strict';
// Only the host key store holds the invitation and desktop proof. Keep both
// out of the shared layout, preferences, terminal history and URL query.
const vaultReplies = new Map();
let nextVaultRequest = 0,
  restoringLink = false,
  identity = '',
  workspaceKey = '';
function handleVaultResult(m) {
  const reply = vaultReplies.get(m.request);
  if (!reply) return;
  vaultReplies.delete(m.request);
  clearTimeout(reply.timeout);
  if (m.error) reply.reject(Error('Secure storage unavailable'));
  else reply.resolve(m.value);
}
function workspaceVault(action, key, value = '') {
  const bridge = window.webkit?.messageHandlers?.prismVault;
  if (bridge) return bridge.postMessage({ action, key, value });
  if (!window.qt) return Promise.reject(Error('Secure storage unavailable'));
  return new Promise((resolve, reject) => {
    const request = ++nextVaultRequest;
    const timeout = setTimeout(() => handleVaultResult({ request, error: true }), 30000);
    vaultReplies.set(request, { resolve, reject, timeout });
    post('vault', { action, key, value, request });
  });
}
function workspaceIdentity() {
  const ref = tab.workspace;
  if (!ref) return '';
  const ws = config.workspaces?.find((w) => w.id === ref.id);
  const saved = ws?.windows.flatMap((w) => w.tabs).find((t) => t.id === ref.tab);
  if (!saved) return '';
  // A visual rename keeps the authorization. A different login, command,
  // directory or tmux target must be paired explicitly.
  return JSON.stringify([
    'prism-link-v1',
    ref.id,
    ref.tab,
    saved.kind,
    saved.host || '',
    saved.session || '',
    !!saved.create,
    saved.command || '',
    saved.cwd || '',
  ]);
}
async function linkDigest(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('');
}
function checkWorkspaceIdentity() {
  if (identity && identity !== workspaceIdentity()) {
    identity = '';
    workspaceKey = '';
    if (remote?.persistent) remote.stop('Saved tab changed. Pair again to enable access.');
  }
}
async function restoreWorkspaceLink() {
  identity = workspaceIdentity();
  if (!identity || !crypto.subtle) return;
  restoringLink = true;
  try {
    const key = await linkDigest(identity);
    if (ended || !identity) return;
    const raw = await workspaceVault('get', key);
    if (!identity || ended || remote) return;
    workspaceKey = key;
    if (!raw) return;
    const record = JSON.parse(raw);
    // Legacy PIN-free approvals must be paired again before a shell can be shared.
    if (!('pinVerifier' in record) && 'secret' in record)
      toast('Saved remote access needs a PIN. Enable sharing again to set one.');
    if (
      record.key !== key ||
      !/^[\w-]{22}$/.test(record.room) ||
      'secret' in record ||
      !/^[\w-]{43}$/.test(record.protectedSecret) ||
      !/^[\w-]{43}$/.test(record.proof) ||
      'pin' in record ||
      !PrismChannel.validVerifier(record.pinVerifier) ||
      typeof record.control !== 'boolean' ||
      !record.email ||
      !Number.isSafeInteger(record.expires) ||
      record.expires <= Date.now()
    ) {
      await workspaceVault('delete', key);
      return;
    }
    record.secret = record.protectedSecret;
    await beginLink(new URL('https://app.terminalprism.com/'), record.control, key, record);
  } catch {
    workspaceKey = '';
    // A missing credential backend should not interrupt ordinary local work.
    // The remote-access panel explains why persistence is unavailable.
  } finally {
    restoringLink = false;
    if (typeof openPanel !== 'undefined' && openPanel === 'checkingLink') linkPanel();
  }
}
