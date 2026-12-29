/**
 * Encrypts bank tokens before they go in D1, so a copy of the database can't read a
 * bank. The key is the `TOKEN_KEY` secret: 32 random bytes, in base64.
 */

export async function encrypt(key: string, name: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    algorithm(iv, name),
    await importKey(key),
    new TextEncoder().encode(value),
  );
  return `${toBase64(iv)}.${toBase64(new Uint8Array(data))}`;
}

export async function decrypt(key: string, name: string, saved: string): Promise<string> {
  const [iv = '', data = ''] = saved.split('.');
  try {
    const value = await crypto.subtle.decrypt(
      algorithm(fromBase64(iv), name),
      await importKey(key),
      fromBase64(data),
    );
    return new TextDecoder().decode(value);
  } catch {
    throw new Error(`The saved token for ${name} can't be read. Was TOKEN_KEY changed?`);
  }
}

export async function importKey(key: string): Promise<CryptoKey> {
  let bytes = new Uint8Array();
  try {
    bytes = fromBase64(key);
  } catch {
    // Reported below.
  }
  if (bytes.length !== 32) throw new Error('TOKEN_KEY must be 32 bytes in base64');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** The name is checked when decrypting, so one bank's token can't stand in for another's. */
function algorithm(iv: Uint8Array, name: string) {
  return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) };
}

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}
