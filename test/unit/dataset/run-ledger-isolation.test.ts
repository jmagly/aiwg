import { describe, expect, it } from 'vitest'
import { RunLedger, createLedgerEvent, verifyLedgerEventDigest } from '../../../src/dataset/ledger.js'
import type { LedgerEvent } from '../../../src/dataset/ledger-types.js'

function event(): LedgerEvent {
  return createLedgerEvent({
    eventId: 'event:private', sequence: 1, recordedAt: '2026-09-02T12:00:00Z',
    producer: { id: 'software:aiwg', version: '1' },
    record: { recordType: 'entity', id: 'entity:private', entityType: 'dataset-revision',
      privacy: 'restricted', digest: { algorithm: 'sha256', value: 'a'.repeat(64) } },
  })
}

function mutate(value: LedgerEvent): void {
  value.eventId = 'event:rewritten'
  value.producer.version = 'changed'
  value.eventDigest.value = '0'.repeat(64)
  if (value.record.recordType === 'entity') {
    value.record.privacy = 'public'
    value.record.digest!.value = 'b'.repeat(64)
  }
}

describe('run ledger defensive copies (#4889)', () => {
  it.each(['input', 'append', 'duplicate append', 'query', 'get', 'snapshot', 'replay'])(
    'isolates mutations through %s while preserving digests and indexes', (surface) => {
      const input = event()
      const expected = structuredClone(input)
      const ledger = surface === 'replay' ? RunLedger.replay([input]) : new RunLedger()
      const appended = surface === 'replay' ? undefined : ledger.append(input)
      const exposed = surface === 'append' ? appended!.event
        : surface === 'duplicate append' ? ledger.append(input).event
        : surface === 'query' ? ledger.query()[0]
        : surface === 'get' ? ledger.get(input.eventId)!
        : surface === 'snapshot' ? ledger.snapshot().events[0] : input
      mutate(exposed)
      expect(ledger.query()).toEqual([expected])
      expect(ledger.snapshot().events).toEqual([expected])
      expect(ledger.get(expected.eventId)).toEqual(expected)
      expect(verifyLedgerEventDigest(ledger.query()[0])).toBe(true)
      expect(ledger.append(expected)).toEqual({ appended: false, event: expected })
      const { eventDigest: _digest, ...content } = expected
      expect(() => ledger.append(createLedgerEvent({ ...content, eventId: 'event:second',
        sequence: 2 }))).toThrow(/record ID.*already exists/)
    },
  )
})
