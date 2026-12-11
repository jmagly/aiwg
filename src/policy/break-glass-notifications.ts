// Channel delivery and its signed audit receipts use existing webhook/activity/ledger surfaces.
import { randomUUID } from 'node:crypto';
import { sendSignedWebhook } from '../a2a/webhook-send.js';
import { formatEntry } from '../activity-log/types.js';
import { resolveStorage } from '../storage/index.js';
import { recordIntent, type EffectLedger } from '../effects/ledger.js';
import { hitlDigest } from './hitl.js';
import type { HitlLayer } from './hitl-types.js';

export const BREAK_GLASS_NOTIFICATION_KIND = 'x.aiwg.break-glass-notification';
export async function notifyBreakGlass(ledger: EffectLedger, layers: HitlLayer[], event: 'issue' | 'use',
  grantId: string, receiptEffectId?: string) {
  const channels = layers.flatMap(l => l.policy?.tiers?.['break-glass']?.notifications ?? []);
  if (!channels.length) throw new Error('break-glass-notifications-missing');
  const unique = new Map(channels.map(channel => [hitlDigest(channel), channel]));
  const eventId = randomUUID();
  const notice = { event: `authorization.break-glass.${event}`, eventId, grantId, at: ledger.now(),
    ...(receiptEffectId ? { receiptEffectId } : {}) };
  const failures: string[] = [];
  for (const [channelDigest, channel] of unique) {
    let delivered = false;
    try {
      if (channel.type === 'webhook') {
        await sendSignedWebhook(channel.url, process.env[channel.secretEnv] ?? '', eventId, notice);
      } else {
        const storage = await resolveStorage('activity_log', ledger.projectDir);
        if (!storage.append) throw new Error('activity-log-append-unavailable');
        await storage.append('activity.log', '\n' + formatEntry({ timestamp: new Date(ledger.now()), operation: 'update',
          summary: `Break-glass ${event}: ${hitlDigest(grantId)}` }) + '\n');
      }
      delivered = true;
    } catch { failures.push(channelDigest); }
    const context = { event, eventId, grantId, channelDigest, delivered, ...(receiptEffectId ? { receiptEffectId } : {}) };
    // Failure to persist delivery evidence always fails closed, even on use.
    await recordIntent(ledger, { kind: BREAK_GLASS_NOTIFICATION_KIND, target: `x-break-glass-notification:${eventId}`,
      context, payloadDigest: hitlDigest(context) });
  }
  if (failures.length) {
    if (event === 'issue') throw new Error('break-glass-notification-failed');
    console.warn(`break-glass-notification-failed: ${failures.length} channel(s); delivery failure recorded in effect ledger`);
  }
  return { eventId, failures };
}
