import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { computeWebhookSignature, verifyWebhookSignature } from './webhook.ts';

test('accepts valid raw hex and sha256= prefixed HMAC signatures', () => {
  const secret = crypto.randomBytes(24).toString('hex');
  const payload = JSON.stringify({ eventId: 'evt_1', paymentRef: 'pay_1', status: 'succeeded' });
  const signature = computeWebhookSignature(payload, secret);

  assert.equal(verifyWebhookSignature(payload, signature, secret), true);
  assert.equal(verifyWebhookSignature(payload, `sha256=${signature}`, secret), true);
});

test('rejects tampered payloads, wrong secrets, malformed strings, and missing headers', () => {
  const secret = crypto.randomBytes(24).toString('hex');
  const otherSecret = crypto.randomBytes(24).toString('hex');
  const payload = JSON.stringify({ eventId: 'evt_1', paymentRef: 'pay_1', status: 'succeeded' });
  const tampered = JSON.stringify({ eventId: 'evt_1', paymentRef: 'pay_1', status: 'failed' });
  const signature = computeWebhookSignature(payload, secret);

  assert.equal(verifyWebhookSignature(tampered, signature, secret), false);
  assert.equal(verifyWebhookSignature(payload, signature, otherSecret), false);
  assert.equal(verifyWebhookSignature(payload, 'not-a-valid-signature', secret), false);
  assert.equal(verifyWebhookSignature(payload, undefined, secret), false);
  assert.equal(verifyWebhookSignature(payload, '', secret), false);
});
