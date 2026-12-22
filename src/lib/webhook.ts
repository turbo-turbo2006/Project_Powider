import crypto from 'node:crypto';

export function computeWebhookSignature(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

export function verifyWebhookSignature(
  rawBody: string,
  providedSignature: string | undefined,
  secret: string,
): boolean {
  if (!providedSignature || !secret) {
    return false;
  }

  const normalized = providedSignature.startsWith('sha256=')
    ? providedSignature.slice('sha256='.length).trim()
    : providedSignature.trim();

  if (!/^[a-f0-9]{64}$/i.test(normalized)) {
    return false;
  }

  const expected = computeWebhookSignature(rawBody, secret);
  const expectedBuf = Buffer.from(expected, 'hex');
  const providedBuf = Buffer.from(normalized, 'hex');

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function hashWebhookPayload(rawBody: string): string {
  return crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');
}
