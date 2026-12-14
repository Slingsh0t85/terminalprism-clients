'use strict';
// A one-use room. Only the opaque room identifier and ephemeral public keys cross
// the relay in cleartext. Both peers prove possession of the invitation secret.
const PrismChannel = (() => {
  const enc = new TextEncoder(),
    dec = new TextDecoder('utf-8', { fatal: true });
  function encode(bytes) {
    let raw = '';
    for (let i = 0; i < bytes.length; i += 16384)
      raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  }
  const decode = (s) =>
    Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const random = (n) => encode(crypto.getRandomValues(new Uint8Array(n)));
  // Keep the existing 22-character room format using the 16 bytes of a UUIDv4.
  function roomId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return encode(bytes);
  }
  // Names must remain available between WebSocket connections. Derive a
  // separate key for this room, independent of the live session keys.
  async function labelKey(secret, room) {
    const seed = await crypto.subtle.importKey('raw', decode(secret), 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: decode(room), info: enc.encode('Prism-1 room label') },
      seed,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  }
  async function sealLabel(secret, room, label) {
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const key = await labelKey(secret, room);
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce },
      key,
      enc.encode(label),
    );
    return encode(nonce) + '.' + encode(new Uint8Array(sealed));
  }
  async function openLabel(secret, room, packet) {
    const [nonce, ciphertext] = packet.split('.');
    const key = await labelKey(secret, room);
    return dec.decode(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(nonce) }, key, decode(ciphertext)),
    );
  }
  function check(ok) {
    if (!ok) throw Error('Invalid link or message');
  }
  // Fixed-width, canonical base64url prevents alternative spellings of the
  // same key or packet from bypassing request and replay checks.
  function unlockBytes(value, length) {
    check(typeof value === 'string' && value.length === Math.ceil((length * 4) / 3));
    check(/^[\w-]+$/.test(value));
    const bytes = decode(value);
    check(bytes.length === length && encode(bytes) === value);
    return bytes;
  }

  const unlockCurve = { name: 'ECDH', namedCurve: 'P-256' };
  async function unlockPair() {
    const pair = await crypto.subtle.generateKey(unlockCurve, false, ['deriveBits']);
    const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
    return { privateKey: pair.privateKey, publicKey: encode(new Uint8Array(raw)) };
  }
  async function unlockKey(privateKey, room, requestId, hostKey, viewerKey, usage) {
    check(hostKey !== viewerKey);
    const peer = unlockBytes(usage === 'encrypt' ? viewerKey : hostKey, 65);
    check(peer[0] === 4);
    const publicKey = await crypto.subtle.importKey('raw', peer, unlockCurve, false, []);
    const shared = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: publicKey },
      privateKey,
      256,
    );
    const seed = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    new Uint8Array(shared).fill(0);
    const transcript = ['Prism-1 invitation unlock', room, requestId, hostKey, viewerKey].join('.');
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: decode(requestId), info: enc.encode(transcript) },
      seed,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage],
    );
  }

  // The account service must authenticate the viewer and authorize its public
  // key for this room before the host wraps the invitation. Only the browser
  // with the corresponding in-memory private key can use that envelope.
  async function wrapLink(secret, room, requestId, publicKey) {
    unlockBytes(secret, 32);
    unlockBytes(room, 16);
    unlockBytes(requestId, 16);
    const host = await unlockPair();
    const key = await unlockKey(
      host.privateKey,
      room,
      requestId,
      host.publicKey,
      publicKey,
      'encrypt',
    );
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce },
      key,
      enc.encode(secret),
    );
    return [host.publicKey, encode(nonce), encode(new Uint8Array(sealed))].join('.');
  }
  async function newUnlock(room) {
    unlockBytes(room, 16);
    const requestId = random(16);
    const pair = await unlockPair();
    const publicKey = pair.publicKey;
    let pending = false;
    async function unwrap(envelope) {
      check(pair.privateKey && !pending);
      // 65-byte raw P-256 key, 12-byte nonce, 43-byte invitation plus GCM tag.
      check(typeof envelope === 'string' && envelope.length === 184);
      const parts = envelope.split('.');
      check(parts.length === 3);
      const [hostKey, nonce, sealed] = parts;
      const iv = unlockBytes(nonce, 12);
      const ciphertext = unlockBytes(sealed, 59);
      pending = true;
      try {
        const key = await unlockKey(
          pair.privateKey,
          room,
          requestId,
          hostKey,
          publicKey,
          'decrypt',
        );
        const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
        const secret = dec.decode(clear);
        unlockBytes(secret, 32);
        pair.privateKey = null;
        return secret;
      } finally {
        pending = false;
      }
    }
    return { requestId, publicKey, unwrap };
  }

  function endpoint(raw, viewer = false) {
    const u = new URL(raw);
    const local = ['localhost', '127.0.0.1'].includes(u.hostname);
    check(!u.username && !u.password && !u.hash && !u.search);
    check(
      u.protocol === (viewer ? 'https:' : 'wss:') ||
        (local && u.protocol === (viewer ? 'http:' : 'ws:')),
    );
    if (!viewer) check(u.pathname === '/');
    return u;
  }
  function iv(n) {
    check(Number.isSafeInteger(n) && n >= 0);
    const bytes = new Uint8Array(12);
    new DataView(bytes.buffer).setBigUint64(4, BigInt(n));
    return bytes;
  }
  async function keys(secret, room, role) {
    const curve = { name: 'ECDH', namedCurve: 'P-256' };
    const pair = await crypto.subtle.generateKey(curve, false, ['deriveBits']);
    const pub = encode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
    const host = role === 'host';
    async function agree(peer) {
      check(typeof peer === 'string' && peer.length === 87 && peer !== pub);
      const key = await crypto.subtle.importKey('raw', decode(peer), curve, false, []);
      const shared = await crypto.subtle.deriveBits(
        { name: 'ECDH', public: key },
        pair.privateKey,
        256,
      );
      const transcript = ['Prism-1', room, host ? pub : peer, host ? peer : pub].join('.');
      const seed = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: decode(secret), info: enc.encode(transcript) },
        seed,
        544,
      );
      const material = new Uint8Array(bits);
      const code = new DataView(bits).getUint32(64).toString(16).padStart(8, '0').toUpperCase();
      const aes = (n, usage) =>
        crypto.subtle.importKey('raw', material.slice(n, n + 32), 'AES-GCM', false, [usage]);
      const send = await aes(host ? 0 : 32, 'encrypt'),
        recv = await aes(host ? 32 : 0, 'decrypt');
      let tx = 0,
        rx = 0;
      return {
        code: code.slice(0, 4) + ' ' + code.slice(4),
        async seal(msg) {
          const data = enc.encode(JSON.stringify(msg));
          check(data.length <= 524288);
          return encode(
            new Uint8Array(
              await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv(tx++) }, send, data),
            ),
          );
        },
        async open(packet) {
          check(typeof packet === 'string' && packet.length < 710000);
          const result = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: iv(rx) },
            recv,
            decode(packet),
          );
          rx++;
          return JSON.parse(dec.decode(result));
        },
      };
    }
    return { pub, agree };
  }
  function connect({
    role,
    room,
    secret,
    relay,
    protocol,
    onReady,
    onVerified,
    onMessage,
    onClose,
  }) {
    check(
      ['host', 'viewer'].includes(role) && /^[\w-]{22}$/.test(room) && /^[\w-]{43}$/.test(secret),
    );
    const url = endpoint(relay);
    url.pathname = '/v1/' + role + '/' + room;
    const ws = protocol ? new WebSocket(url.href, protocol) : new WebSocket(url.href);
    let closed = false,
      verified = false,
      cipher,
      sendQ = Promise.resolve(),
      recvQ = Promise.resolve(),
      queued = 0,
      inbound = 0;
    const host = role === 'host',
      pair = keys(secret, room, role);
    const expires = Date.now() + 3600000;
    const timer = setInterval(() => {
      if (Date.now() >= expires) stop('Link expired');
    }, 1000);
    const pending = setTimeout(() => {
      if (!host && !verified) stop('Invitation expired');
    }, 300000);
    function stop(reason = 'Disconnected') {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      clearTimeout(pending);
      ws.close();
      onClose(reason);
    }
    function fail() {
      stop('Link failed or authentication did not match');
    }
    function write(s) {
      if (closed) return;
      check(ws.readyState === 1 && ws.bufferedAmount < 2097152);
      ws.send(s);
    }
    function send(m) {
      if (closed || !cipher) return;
      if (++queued > 128) return stop('Connection too slow');
      sendQ = sendQ
        .then(async () => {
          if (!closed) write(await cipher.seal(m));
          queued--;
        })
        .catch(fail);
    }
    async function receive(data) {
      if (closed) return;
      check(Date.now() < expires);
      if (!cipher) {
        const local = await pair;
        cipher = await local.agree(data);
        if (host) write(local.pub);
        send({ proof: role });
      } else {
        const m = await cipher.open(data);
        if (closed) return;
        if (!verified) {
          check(m.proof === (host ? 'viewer' : 'host'));
          verified = true;
          onVerified(cipher.code);
        } else onMessage(m);
      }
    }
    ws.onopen = async () => {
      try {
        const local = await pair;
        if (!host) write(local.pub);
        if (!closed) onReady?.();
      } catch {
        fail();
      }
    };
    ws.onmessage = (e) => {
      if (++inbound > 128) return stop('Connection too busy');
      recvQ = recvQ
        .then(() => receive(e.data))
        .then(() => inbound--)
        .catch(fail);
    };
    ws.onclose = () => stop('The other device disconnected or the link expired');
    ws.onerror = () => stop('Could not connect to the relay');
    return { send, stop };
  }
  return {
    keys,
    connect,
    endpoint,
    random,
    encode,
    roomId,
    sealLabel,
    openLabel,
    newUnlock,
    wrapLink,
  };
})();
if (typeof module !== 'undefined') module.exports = PrismChannel;
