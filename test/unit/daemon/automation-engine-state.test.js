/**
 * Unit tests for AutomationEngine
 *
 * Tests trigger-action rule processing, condition evaluation,
 * cooldowns, approval gates, and action execution.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AutomationEngine } from '../../../tools/daemon/automation-engine.mjs';

describe('AutomationEngine', () => {
  describe('getStatus', () => {
    it('should return correct structure', () => {
      const engine = new AutomationEngine();
      engine.loadRules([
        {
          id: 'r1',
          trigger: { type: 'test' },
          action: { type: 'notify' },
          cooldownMs: 5000,
          requiresApproval: true,
        },
      ]);

      const status = engine.getStatus();

      expect(status).toHaveProperty('enabled');
      expect(status).toHaveProperty('ruleCount');
      expect(status).toHaveProperty('rules');
      expect(status).toHaveProperty('recentExecutions');
      expect(status.enabled).toBe(true);
      expect(status.ruleCount).toBe(1);
      expect(status.rules).toHaveLength(1);
      expect(status.rules[0]).toEqual({
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'notify' },
        enabled: true,
        cooldownMs: 5000,
        requiresApproval: true,
      });
    });

    it('should return last 10 recent executions', () => {
      const engine = new AutomationEngine();
      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      // Simulate 15 executions
      for (let i = 0; i < 15; i++) {
        engine.executionLog.push({
          ruleId: `r${i}`,
          eventType: 'test',
          status: 'notified',
          timestamp: new Date().toISOString(),
        });
      }

      const status = engine.getStatus();

      expect(status.recentExecutions).toHaveLength(10);
      expect(status.recentExecutions.map(entry => entry.ruleId)).toEqual([
        'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14',
      ]);
    });

    it('should show rule enabled state', () => {
      const engine = new AutomationEngine();
      engine.loadRules([
        {
          id: 'r1',
          trigger: { type: 'test' },
          action: { type: 'notify' },
          enabled: false,
        },
      ]);

      const status = engine.getStatus();

      expect(status.rules[0].enabled).toBe(false);
    });
  });

  describe('getRule', () => {
    it('should find rule by id', () => {
      const engine = new AutomationEngine();
      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
        { id: 'r2', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      const rule = engine.getRule('r2');

      expect(rule).not.toBe(null);
      expect(rule.id).toBe('r2');
    });

    it('should return null for unknown id', () => {
      const engine = new AutomationEngine();
      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      const rule = engine.getRule('nonexistent');

      expect(rule).toBe(null);
    });

    it('should return null when no rules loaded', () => {
      const engine = new AutomationEngine();

      const rule = engine.getRule('r1');

      expect(rule).toBe(null);
    });
  });

  describe('setRuleEnabled', () => {
    it('should enable a rule', () => {
      const engine = new AutomationEngine();
      const eventSpy = vi.fn();
      engine.on('rule:toggled', eventSpy);

      engine.loadRules([
        {
          id: 'r1',
          trigger: { type: 'test' },
          action: { type: 'notify' },
          enabled: false,
        },
      ]);

      const result = engine.setRuleEnabled('r1', true);

      expect(result).toBe(true);
      expect(engine.rules[0].enabled).toBe(true);
      expect(eventSpy).toHaveBeenCalledWith({ id: 'r1', enabled: true });
    });

    it('should disable a rule', () => {
      const engine = new AutomationEngine();
      const eventSpy = vi.fn();
      engine.on('rule:toggled', eventSpy);

      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      const result = engine.setRuleEnabled('r1', false);

      expect(result).toBe(true);
      expect(engine.rules[0].enabled).toBe(false);
      expect(eventSpy).toHaveBeenCalledWith({ id: 'r1', enabled: false });
    });

    it('should return false for unknown rule', () => {
      const engine = new AutomationEngine();
      const eventSpy = vi.fn();
      engine.on('rule:toggled', eventSpy);

      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      const result = engine.setRuleEnabled('nonexistent', true);

      expect(result).toBe(false);
      expect(eventSpy).not.toHaveBeenCalled();
    });

    it('should emit rule:toggled event', () => {
      const engine = new AutomationEngine();
      const eventSpy = vi.fn();
      engine.on('rule:toggled', eventSpy);

      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      engine.setRuleEnabled('r1', false);

      expect(eventSpy).toHaveBeenCalledTimes(1);
      expect(eventSpy).toHaveBeenCalledWith({ id: 'r1', enabled: false });
    });
  });

  describe('getExecutionLog', () => {
    it('should return last N entries', () => {
      const engine = new AutomationEngine();

      for (let i = 0; i < 100; i++) {
        engine.executionLog.push({
          ruleId: `r${i}`,
          eventType: 'test',
          status: 'notified',
          timestamp: new Date().toISOString(),
        });
      }

      const log = engine.getExecutionLog(10);

      expect(log).toHaveLength(10);
      expect(log[0].ruleId).toBe('r90');
      expect(log[9].ruleId).toBe('r99');
    });

    it('should default to 50 entries', () => {
      const engine = new AutomationEngine();

      for (let i = 0; i < 100; i++) {
        engine.executionLog.push({
          ruleId: `r${i}`,
          eventType: 'test',
          status: 'notified',
          timestamp: new Date().toISOString(),
        });
      }

      const log = engine.getExecutionLog();

      expect(log).toHaveLength(50);
      expect(log[0].ruleId).toBe('r50');
      expect(log[49].ruleId).toBe('r99');
    });

    it('should return all entries if fewer than limit', () => {
      const engine = new AutomationEngine();

      for (let i = 0; i < 5; i++) {
        engine.executionLog.push({
          ruleId: `r${i}`,
          eventType: 'test',
          status: 'notified',
          timestamp: new Date().toISOString(),
        });
      }

      const log = engine.getExecutionLog(50);

      expect(log).toHaveLength(5);
    });
  });

  describe('ruleCount', () => {
    it('should return correct count', () => {
      const engine = new AutomationEngine();

      expect(engine.ruleCount).toBe(0);

      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
        { id: 'r2', trigger: { type: 'test' }, action: { type: 'notify' } },
        { id: 'r3', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      expect(engine.ruleCount).toBe(3);
    });
  });

  describe('_validateRule', () => {
    let engine;

    beforeEach(() => {
      engine = new AutomationEngine();
    });

    it('should reject rule with missing id', () => {
      const invalidSpy = vi.fn();
      engine.on('rule:invalid', invalidSpy);

      const result = engine._validateRule({
        trigger: { type: 'test' },
        action: { type: 'notify' },
      });

      expect(result).toBe(null);
      expect(invalidSpy).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Missing or invalid rule id' })
      );
    });

    it('should reject rule with non-string id', () => {
      const invalidSpy = vi.fn();
      engine.on('rule:invalid', invalidSpy);

      const result = engine._validateRule({
        id: 123,
        trigger: { type: 'test' },
        action: { type: 'notify' },
      });

      expect(result).toBe(null);
      expect(invalidSpy).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Missing or invalid rule id' })
      );
    });

    it('should reject rule with missing trigger', () => {
      const invalidSpy = vi.fn();
      engine.on('rule:invalid', invalidSpy);

      const result = engine._validateRule({
        id: 'r1',
        action: { type: 'notify' },
      });

      expect(result).toBe(null);
      expect(invalidSpy).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Missing trigger' })
      );
    });

    it('should reject rule with missing action', () => {
      const invalidSpy = vi.fn();
      engine.on('rule:invalid', invalidSpy);

      const result = engine._validateRule({
        id: 'r1',
        trigger: { type: 'test' },
      });

      expect(result).toBe(null);
      expect(invalidSpy).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Missing action' })
      );
    });

    it('should emit rule:invalid event', () => {
      const invalidSpy = vi.fn();
      engine.on('rule:invalid', invalidSpy);

      engine._validateRule({ trigger: { type: 'test' }, action: { type: 'notify' } });

      expect(invalidSpy).toHaveBeenCalledTimes(1);
    });

    it('should return validated rule with defaults', () => {
      const result = engine._validateRule({
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'notify' },
      });

      expect(result).toEqual({
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'notify' },
        enabled: true,
        cooldownMs: 0,
        requiresApproval: false,
        conditions: [],
        description: '',
      });
    });

    it('should preserve custom fields', () => {
      const result = engine._validateRule({
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'notify' },
        enabled: false,
        cooldownMs: 5000,
        requiresApproval: true,
        conditions: [{ field: 'x', operator: 'eq', value: 1 }],
        description: 'Test rule',
      });

      expect(result.enabled).toBe(false);
      expect(result.cooldownMs).toBe(5000);
      expect(result.requiresApproval).toBe(true);
      expect(result.conditions).toHaveLength(1);
      expect(result.description).toBe('Test rule');
    });
  });

});
