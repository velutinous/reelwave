// Token encryption (AES-256-GCM via node:crypto), HMAC helpers, and Meta signed_request verification.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function encryptSecret(plaintext: string, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), ct]);
}

export function decryptSecret(blob: Buffer, key: Buffer): string {
  if (blob[0] !== 1) throw new Error('unknown ciphertext version');
  const iv = blob.subarray(1, 13);
  const tag = blob.subarray(13, 29);
  const ct = blob.subarray(29);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export function hmacHex(secret: Buffer | string, value: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Parse Meta's signed_request ("sig.payload", base64url) and verify HMAC-SHA256 with the app secret. */
export function parseSignedRequest(signedRequest: string, appSecret: string): Record<string, unknown> | null {
  const parts = signedRequest.split('.');
  if (parts.length !== 2) return null;
  const [encSig, payload] = parts as [string, string];
  const sig = Buffer.from(encSig, 'base64url');
  const expected = createHmac('sha256', appSecret).update(payload).digest();
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof data === 'object' && data !== null ? data : null;
  } catch {
    return null;
  }
}

export function redact(text: string): string {
  return text
    .replace(/(access_token=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/(client_secret=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/("access_token"\s*:\s*")[^"]+/gi, '$1[redacted]')
    .replace(/(signed_request=)[^&\s"']+/gi, '$1[redacted]');
}
