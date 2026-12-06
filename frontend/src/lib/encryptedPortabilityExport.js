const KDF = { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 };
const MAX_EXPORT_BYTES = 64 * 1024 ** 2;
const encoder = new TextEncoder();

export function supportsEncryptedExport() {
  return globalThis.isSecureContext && Boolean(globalThis.crypto?.subtle);
}

export function validExportPassphrase(value) {
  const bytes = encoder.encode(value);
  const valid = bytes.length >= 12 && bytes.length <= 1024;
  bytes.fill(0);
  return valid;
}

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function encryptPortabilityExport(blob, format, passphrase) {
  if (!supportsEncryptedExport()) throw new Error('Encrypted downloads require HTTPS or localhost.');
  if (!validExportPassphrase(passphrase)) throw new Error('Enter a passphrase between 12 and 1,024 UTF-8 bytes.');
  if (blob.size > MAX_EXPORT_BYTES) {
    throw new Error('This export exceeds the 64 MiB encryption limit. Try a smaller CSV export.');
  }
  if (format !== 'json' && format !== 'csv') throw new Error('Choose JSON or CSV.');

  const salt = crypto.getRandomValues(new Uint8Array(32));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const metadata = encoder.encode(
    JSON.stringify({
      format: 'collectz.encrypted-export.v1',
      payload: `portability-${format}`,
      cipher: 'A256GCM',
      kdf: KDF,
      salt: hex(salt),
      nonce: hex(nonce)
    })
  );
  const header = new Uint8Array(6 + metadata.length);
  header.set(encoder.encode('CZB1'));
  new DataView(header.buffer).setUint16(4, metadata.length);
  header.set(metadata, 6);

  const bytes = encoder.encode(passphrase);
  let material;
  try {
    material = await crypto.subtle.importKey('raw', bytes, KDF.name, false, ['deriveKey']);
  } finally {
    bytes.fill(0);
  }
  const key = await crypto.subtle.deriveKey({ ...KDF, salt }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const input = await blob.arrayBuffer();
  try {
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: header, tagLength: 128 }, key, input);
    return new Blob([header, ciphertext], { type: 'application/octet-stream' });
  } finally {
    new Uint8Array(input).fill(0);
  }
}
