/**
 * Unit tests for AutomationEngine
 *
 * Tests trigger-action rule processing, condition evaluation,
 * cooldowns, approval gates, and action execution.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AutomationEngine } from '../../../tools/daemon/automation-engine.mjs';

describe('AutomationEngine', () => {
  describe('constructor', () => {
    it('should initialize with default options', () => {
      const engine = new AutomationEngine();

      expect(engine.rules).toEqual([]);
      expect(engine.supervisor).toBe(null);
      expect(engine.enabled).toBe(true);
      expect(engine.cooldowns).toBeInstanceOf(Map);
      expect(engine.executionLog).toEqual([]);
      expect(engine.maxLogEntries).toBe(500);
      expect(engine.approvalHandler).toBe(null);
    });

    it('should initialize with custom options', () => {
      const mockSupervisor = { submit: vi.fn() };
      const mockApprovalHandler = vi.fn();

      const engine = new AutomationEngine({
        supervisor: mockSupervisor,
        maxLogEntries: 100,
        approvalHandler: mockApprovalHandler,
      });

      expect(engine.supervisor).toBe(mockSupervisor);
      expect(engine.maxLogEntries).toBe(100);
      expect(engine.approvalHandler).toBe(mockApprovalHandler);
    });

    it('should initialize with enabled=false', () => {
      const engine = new AutomationEngine({ enabled: false });

      expect(engine.enabled).toBe(false);
    });

    it('should be an EventEmitter', () => {
      const engine = new AutomationEngine();

      expect(engine.on).toBeInstanceOf(Function);
      expect(engine.emit).toBeInstanceOf(Function);
    });
  });

  describe('loadRules', () => {
    it('should load valid rules', () => {
      const engine = new AutomationEngine();
      const eventSpy = vi.fn();
      engine.on('rules:loaded', eventSpy);

      const rules = [
        { id: 'rule1', trigger: { type: 'file:modified' }, action: { type: 'notify' } },
        { id: 'rule2', trigger: { type: 'error' }, action: { type: 'agent' } },
      ];

      engine.loadRules(rules);

      expect(engine.rules).toHaveLength(2);
      expect(engine.rules[0].id).toBe('rule1');
      expect(engine.rules[1].id).toBe('rule2');
      expect(eventSpy).toHaveBeenCalledWith({ count: 2 });
    });

    it('should skip invalid rules with missing id', () => {
      const engine = new AutomationEngine();
      const invalidSpy = vi.fn();
      engine.on('rule:invalid', invalidSpy);

      const rules = [
        { trigger: { type: 'test' }, action: { type: 'notify' } },
        { id: '', trigger: { type: 'test' }, action: { type: 'notify' } },
      ];

      engine.loadRules(rules);

      expect(engine.rules).toHaveLength(0);
      expect(invalidSpy).toHaveBeenCalledTimes(2);
      expect(invalidSpy).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Missing or invalid rule id' })
      );
    });

    it('should skip invalid rules with missing trigger', () => {
      const engine = new AutomationEngine();
      const invalidSpy = vi.fn();
      engine.on('rule:invalid', invalidSpy);

      const rules = [{ id: 'rule1', action: { type: 'notify' } }];

      engine.loadRules(rules);

      expect(engine.rules).toHaveLength(0);
      expect(invalidSpy).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Missing trigger' })
      );
    });

    it('should skip invalid rules with missing action', () => {
      const engine = new AutomationEngine();
      const invalidSpy = vi.fn();
      engine.on('rule:invalid', invalidSpy);

      const rules = [{ id: 'rule1', trigger: { type: 'test' } }];

      engine.loadRules(rules);

      expect(engine.rules).toHaveLength(0);
      expect(invalidSpy).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Missing action' })
      );
    });

    it('should emit rules:loaded event with count', () => {
      const engine = new AutomationEngine();
      const eventSpy = vi.fn();
      engine.on('rules:loaded', eventSpy);

      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      expect(eventSpy).toHaveBeenCalledWith({ count: 1 });
    });

    it('should clear existing rules before loading new ones', () => {
      const engine = new AutomationEngine();
      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);
      expect(engine.rules).toHaveLength(1);

      engine.loadRules([
        { id: 'r2', trigger: { type: 'test' }, action: { type: 'notify' } },
        { id: 'r3', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      expect(engine.rules).toHaveLength(2);
      expect(engine.rules[0].id).toBe('r2');
      expect(engine.rules[1].id).toBe('r3');
    });

    it('should set default values for optional fields', () => {
      const engine = new AutomationEngine();

      engine.loadRules([
        { id: 'rule1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      const rule = engine.rules[0];
      expect(rule.enabled).toBe(true);
      expect(rule.cooldownMs).toBe(0);
      expect(rule.requiresApproval).toBe(false);
      expect(rule.conditions).toEqual([]);
      expect(rule.description).toBe('');
    });

    it('should preserve custom optional fields', () => {
      const engine = new AutomationEngine();

      engine.loadRules([
        {
          id: 'rule1',
          trigger: { type: 'test' },
          action: { type: 'notify' },
          enabled: false,
          cooldownMs: 5000,
          requiresApproval: true,
          conditions: [{ field: 'severity', operator: 'eq', value: 'high' }],
          description: 'Test rule',
        },
      ]);

      const rule = engine.rules[0];
      expect(rule.enabled).toBe(false);
      expect(rule.cooldownMs).toBe(5000);
      expect(rule.requiresApproval).toBe(true);
      expect(rule.conditions).toHaveLength(1);
      expect(rule.description).toBe('Test rule');
    });
  });

  describe('processEvent', () => {
    let engine;

    beforeEach(() => {
      engine = new AutomationEngine();
    });

    it('should skip processing when disabled', async () => {
      engine.setEnabled(false);
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
      ]);

      await engine.processEvent({ type: 'test' });

      expect(executeSpy).not.toHaveBeenCalled();
    });

    it('should match rules by type', async () => {
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        { id: 'r1', trigger: { type: 'file:modified' }, action: { type: 'notify' } },
        { id: 'r2', trigger: { type: 'error' }, action: { type: 'notify' } },
      ]);

      await engine.processEvent({ type: 'file:modified', path: '/test.js' });

      expect(executeSpy).toHaveBeenCalledTimes(1);
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'r1' }),
        expect.objectContaining({ type: 'file:modified' })
      );
    });

    it('should match rules by source', async () => {
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        { id: 'r1', trigger: { source: 'watcher' }, action: { type: 'notify' } },
        { id: 'r2', trigger: { source: 'api' }, action: { type: 'notify' } },
      ]);

      await engine.processEvent({ type: 'event', source: 'watcher' });

      expect(executeSpy).toHaveBeenCalledTimes(1);
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'r1' }),
        expect.any(Object)
      );
    });

    it('should match rules by pattern', async () => {
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        {
          id: 'r1',
          trigger: { pattern: 'file:.*' },
          action: { type: 'notify' },
        },
      ]);

      await engine.processEvent({ type: 'file:modified', source: 'watcher' });

      expect(executeSpy).toHaveBeenCalledTimes(1);
    });

    it('should not match rules with pattern mismatch', async () => {
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        {
          id: 'r1',
          trigger: { pattern: 'error:.*' },
          action: { type: 'notify' },
        },
      ]);

      await engine.processEvent({ type: 'file:modified', source: 'watcher' });

      expect(executeSpy).not.toHaveBeenCalled();
    });

    it('should match rules with conditions', async () => {
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        {
          id: 'r1',
          trigger: { type: 'error' },
          action: { type: 'notify' },
          conditions: [{ field: 'severity', operator: 'eq', value: 'high' }],
        },
      ]);

      await engine.processEvent({ type: 'error', severity: 'high' });

      expect(executeSpy).toHaveBeenCalledTimes(1);
    });

    it('should not match rules when conditions fail', async () => {
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        {
          id: 'r1',
          trigger: { type: 'error' },
          action: { type: 'notify' },
          conditions: [{ field: 'severity', operator: 'eq', value: 'high' }],
        },
      ]);

      await engine.processEvent({ type: 'error', severity: 'low' });

      expect(executeSpy).not.toHaveBeenCalled();
    });

    it('should respect cooldowns', async () => {
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        {
          id: 'r1',
          trigger: { type: 'test' },
          action: { type: 'notify' },
          cooldownMs: 1000,
        },
      ]);

      await engine.processEvent({ type: 'test' });
      expect(executeSpy).toHaveBeenCalledTimes(1);

      await engine.processEvent({ type: 'test' });
      expect(executeSpy).toHaveBeenCalledTimes(1); // Still 1, blocked by cooldown
    });

    it('should execute multiple matching rules', async () => {
      const executeSpy = vi.spyOn(engine, '_executeRule');

      engine.loadRules([
        { id: 'r1', trigger: { type: 'test' }, action: { type: 'notify' } },
        { id: 'r2', trigger: { type: 'test' }, action: { type: 'webhook' } },
      ]);

      await engine.processEvent({ type: 'test' });

      expect(executeSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe('setEnabled', () => {
    it('should enable the engine', () => {
      const engine = new AutomationEngine({ enabled: false });
      const eventSpy = vi.fn();
      engine.on('engine:toggled', eventSpy);

      engine.setEnabled(true);

      expect(engine.enabled).toBe(true);
      expect(eventSpy).toHaveBeenCalledWith({ enabled: true });
    });

    it('should disable the engine', () => {
      const engine = new AutomationEngine();
      const eventSpy = vi.fn();
      engine.on('engine:toggled', eventSpy);

      engine.setEnabled(false);

      expect(engine.enabled).toBe(false);
      expect(eventSpy).toHaveBeenCalledWith({ enabled: false });
    });

    it('should emit engine:toggled event', () => {
      const engine = new AutomationEngine();
      const eventSpy = vi.fn();
      engine.on('engine:toggled', eventSpy);

      engine.setEnabled(false);

      expect(eventSpy).toHaveBeenCalledTimes(1);
      expect(eventSpy).toHaveBeenCalledWith({ enabled: false });
    });
  });

});
