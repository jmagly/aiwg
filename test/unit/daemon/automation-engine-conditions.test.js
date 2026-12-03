/**
 * Unit tests for AutomationEngine
 *
 * Tests trigger-action rule processing, condition evaluation,
 * cooldowns, approval gates, and action execution.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AutomationEngine } from '../../../tools/daemon/automation-engine.mjs';

describe('AutomationEngine', () => {
  describe('_matchesRule', () => {
    let engine;

    beforeEach(() => {
      engine = new AutomationEngine();
    });

    it('should not match disabled rule', () => {
      const rule = { id: 'r1', trigger: { type: 'test' }, enabled: false };
      const event = { type: 'test' };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(false);
    });

    it('should match by type', () => {
      const rule = { id: 'r1', trigger: { type: 'test' }, enabled: true };
      const event = { type: 'test' };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(true);
    });

    it('should not match different type', () => {
      const rule = { id: 'r1', trigger: { type: 'test' }, enabled: true };
      const event = { type: 'other' };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(false);
    });

    it('should match by source', () => {
      const rule = { id: 'r1', trigger: { source: 'watcher' }, enabled: true };
      const event = { type: 'test', source: 'watcher' };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(true);
    });

    it('should not match different source', () => {
      const rule = { id: 'r1', trigger: { source: 'watcher' }, enabled: true };
      const event = { type: 'test', source: 'api' };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(false);
    });

    it('should match by pattern', () => {
      const rule = { id: 'r1', trigger: { pattern: 'file:.*' }, enabled: true };
      const event = { type: 'file:modified', source: 'watcher' };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(true);
    });

    it('should not match pattern mismatch', () => {
      const rule = { id: 'r1', trigger: { pattern: 'error:.*' }, enabled: true };
      const event = { type: 'file:modified', source: 'watcher' };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(false);
    });

    it('should match with all conditions passing', () => {
      const rule = {
        id: 'r1',
        trigger: { type: 'error' },
        enabled: true,
        conditions: [
          { field: 'severity', operator: 'eq', value: 'high' },
          { field: 'count', operator: 'gt', value: 5 },
        ],
      };
      const event = { type: 'error', severity: 'high', count: 10 };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(true);
    });

    it('should not match when any condition fails', () => {
      const rule = {
        id: 'r1',
        trigger: { type: 'error' },
        enabled: true,
        conditions: [
          { field: 'severity', operator: 'eq', value: 'high' },
          { field: 'count', operator: 'gt', value: 5 },
        ],
      };
      const event = { type: 'error', severity: 'high', count: 3 };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(false);
    });

    it('should respect cooldown', () => {
      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        enabled: true,
        cooldownMs: 1000,
      };
      const event = { type: 'test' };

      engine.cooldowns.set('r1', Date.now());

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(false);
    });

    it('should match after cooldown expires', () => {
      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        enabled: true,
        cooldownMs: 100,
      };
      const event = { type: 'test' };

      engine.cooldowns.set('r1', Date.now() - 200);

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(true);
    });

    it('should match when cooldown is 0', () => {
      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        enabled: true,
        cooldownMs: 0,
      };
      const event = { type: 'test' };

      const result = engine._matchesRule(rule, event);

      expect(result).toBe(true);
    });
  });

  describe('_evaluateCondition', () => {
    let engine;

    beforeEach(() => {
      engine = new AutomationEngine();
    });

    it('should evaluate eq operator', () => {
      const testCases = [
        { condition: { field: 'x', operator: 'eq', value: 5 }, event: { x: 5 }, expected: true },
        { condition: { field: 'x', operator: 'eq', value: 5 }, event: { x: 10 }, expected: false },
        {
          condition: { field: 'name', operator: 'eq', value: 'test' },
          event: { name: 'test' },
          expected: true,
        },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate equals operator', () => {
      const condition = { field: 'status', operator: 'equals', value: 'active' };
      const event = { status: 'active' };

      const result = engine._evaluateCondition(condition, event);

      expect(result).toBe(true);
    });

    it('should evaluate neq operator', () => {
      const testCases = [
        { condition: { field: 'x', operator: 'neq', value: 5 }, event: { x: 10 }, expected: true },
        { condition: { field: 'x', operator: 'neq', value: 5 }, event: { x: 5 }, expected: false },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate not_equals operator', () => {
      const condition = { field: 'status', operator: 'not_equals', value: 'inactive' };
      const event = { status: 'active' };

      const result = engine._evaluateCondition(condition, event);

      expect(result).toBe(true);
    });

    it('should evaluate contains operator', () => {
      const testCases = [
        {
          condition: { field: 'message', operator: 'contains', value: 'error' },
          event: { message: 'An error occurred' },
          expected: true,
        },
        {
          condition: { field: 'message', operator: 'contains', value: 'error' },
          event: { message: 'Success' },
          expected: false,
        },
        {
          condition: { field: 'count', operator: 'contains', value: 'x' },
          event: { count: 5 },
          expected: false,
        },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate matches operator', () => {
      const testCases = [
        {
          condition: { field: 'path', operator: 'matches', value: '.*\\.js$' },
          event: { path: '/src/test.js' },
          expected: true,
        },
        {
          condition: { field: 'path', operator: 'matches', value: '.*\\.js$' },
          event: { path: '/src/test.ts' },
          expected: false,
        },
        {
          condition: { field: 'count', operator: 'matches', value: '\\d+' },
          event: { count: 5 },
          expected: false,
        },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate gt operator', () => {
      const testCases = [
        { condition: { field: 'count', operator: 'gt', value: 5 }, event: { count: 10 }, expected: true },
        { condition: { field: 'count', operator: 'gt', value: 5 }, event: { count: 5 }, expected: false },
        { condition: { field: 'count', operator: 'gt', value: 5 }, event: { count: 3 }, expected: false },
        {
          condition: { field: 'name', operator: 'gt', value: 5 },
          event: { name: 'test' },
          expected: false,
        },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate lt operator', () => {
      const testCases = [
        { condition: { field: 'count', operator: 'lt', value: 5 }, event: { count: 3 }, expected: true },
        { condition: { field: 'count', operator: 'lt', value: 5 }, event: { count: 5 }, expected: false },
        { condition: { field: 'count', operator: 'lt', value: 5 }, event: { count: 10 }, expected: false },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate gte operator', () => {
      const testCases = [
        { condition: { field: 'count', operator: 'gte', value: 5 }, event: { count: 10 }, expected: true },
        { condition: { field: 'count', operator: 'gte', value: 5 }, event: { count: 5 }, expected: true },
        { condition: { field: 'count', operator: 'gte', value: 5 }, event: { count: 3 }, expected: false },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate lte operator', () => {
      const testCases = [
        { condition: { field: 'count', operator: 'lte', value: 5 }, event: { count: 3 }, expected: true },
        { condition: { field: 'count', operator: 'lte', value: 5 }, event: { count: 5 }, expected: true },
        { condition: { field: 'count', operator: 'lte', value: 5 }, event: { count: 10 }, expected: false },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate exists operator', () => {
      const testCases = [
        { condition: { field: 'x', operator: 'exists' }, event: { x: 5 }, expected: true },
        { condition: { field: 'x', operator: 'exists' }, event: { x: null }, expected: false },
        { condition: { field: 'x', operator: 'exists' }, event: {}, expected: false },
        { condition: { field: 'x', operator: 'exists' }, event: { x: undefined }, expected: false },
        { condition: { field: 'x', operator: 'exists' }, event: { x: 0 }, expected: true },
        { condition: { field: 'x', operator: 'exists' }, event: { x: '' }, expected: true },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should evaluate not_exists operator', () => {
      const testCases = [
        { condition: { field: 'x', operator: 'not_exists' }, event: {}, expected: true },
        { condition: { field: 'x', operator: 'not_exists' }, event: { x: null }, expected: true },
        { condition: { field: 'x', operator: 'not_exists' }, event: { x: undefined }, expected: true },
        { condition: { field: 'x', operator: 'not_exists' }, event: { x: 5 }, expected: false },
        { condition: { field: 'x', operator: 'not_exists' }, event: { x: 0 }, expected: false },
      ];

      for (const { condition, event, expected } of testCases) {
        const result = engine._evaluateCondition(condition, event);
        expect(result).toBe(expected);
      }
    });

    it('should return false for unknown operator', () => {
      const condition = { field: 'x', operator: 'unknown', value: 5 };
      const event = { x: 5 };

      const result = engine._evaluateCondition(condition, event);

      expect(result).toBe(false);
    });
  });

  describe('_getNestedField', () => {
    let engine;

    beforeEach(() => {
      engine = new AutomationEngine();
    });

    it('should get simple path', () => {
      const obj = { x: 5 };
      const result = engine._getNestedField(obj, 'x');
      expect(result).toBe(5);
    });

    it('should get nested path', () => {
      const obj = { user: { profile: { name: 'Alice' } } };
      const result = engine._getNestedField(obj, 'user.profile.name');
      expect(result).toBe('Alice');
    });

    it('should return undefined for missing path', () => {
      const obj = { x: 5 };
      const result = engine._getNestedField(obj, 'y');
      expect(result).toBe(undefined);
    });

    it('should return undefined for deeply missing path', () => {
      const obj = { user: { profile: {} } };
      const result = engine._getNestedField(obj, 'user.profile.name');
      expect(result).toBe(undefined);
    });

    it('should return undefined when intermediate value is null', () => {
      const obj = { user: null };
      const result = engine._getNestedField(obj, 'user.profile.name');
      expect(result).toBe(undefined);
    });

    it('should return undefined when intermediate value is undefined', () => {
      const obj = { user: undefined };
      const result = engine._getNestedField(obj, 'user.profile.name');
      expect(result).toBe(undefined);
    });

    it('should handle array-like paths', () => {
      const obj = { items: { 0: 'first' } };
      const result = engine._getNestedField(obj, 'items.0');
      expect(result).toBe('first');
    });
  });

});
