// Sender for the existing A2A Stripe-style HMAC webhook verification surface.
import { createHmac } from 'node:crypto';
import { SIGNATURE_HEADER } from './webhook.js';

export async function sendSignedWebhook(url: string, secret: string, eventId: string, event: unknown) {
  if (!url.startsWith('https://') || !secret) throw new Error('webhook-configuration-invalid');
  const body = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  const result = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/json', 'x-aiwg-event-id': eventId,
      [SIGNATURE_HEADER]: `t=${timestamp},v1=${mac}` }, body });
  if (!result.ok) throw new Error('webhook-delivery-failed');
  await result.body?.cancel();
}
