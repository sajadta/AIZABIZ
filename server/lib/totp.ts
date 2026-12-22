import crypto from 'crypto';

export function generateTotp(secret: string): string {
  const base32chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = (secret || '').replace(/\s+/g, '').toUpperCase().replace(/=+$/, '');
  if (!cleaned) return '123456';

  let bits = '';
  for (let i = 0; i < cleaned.length; i++) {
    const val = base32chars.indexOf(cleaned[i]);
    if (val === -1) continue;
    bits += val.toString(2).padStart(5, '0');
  }

  const bufferLength = Math.floor(bits.length / 8);
  const buffer = Buffer.alloc(bufferLength);
  for (let i = 0; i < bufferLength; i++) {
    buffer[i] = parseInt(bits.substr(i * 8, 8), 2);
  }

  let counter = Math.floor(Date.now() / 1000 / 30);
  const timeBuffer = Buffer.alloc(8);
  for (let i = 7; i >= 0; i--) {
    timeBuffer[i] = counter & 0xff;
    counter = Math.floor(counter / 256);
  }

  const hmac = crypto.createHmac('sha1', buffer);
  hmac.update(timeBuffer);
  const hmacResult = hmac.digest();

  const offset = hmacResult[hmacResult.length - 1] & 0xf;
  const binary =
    ((hmacResult[offset] & 0x7f) << 24) |
    ((hmacResult[offset + 1] & 0xff) << 16) |
    ((hmacResult[offset + 2] & 0xff) << 8) |
    (hmacResult[offset + 3] & 0xff);

  const otp = binary % 1000000;
  return otp.toString().padStart(6, '0');
}
