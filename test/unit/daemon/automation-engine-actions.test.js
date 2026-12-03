/**
 * Unit tests for AutomationEngine
 *
 * Tests trigger-action rule processing, condition evaluation,
 * cooldowns, approval gates, and action execution.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AutomationEngine } from '../../../tools/daemon/automation-engine.mjs';

describe('AutomationEngine', () => {
  describe('_executeRule', () => {
    let engine;
    let mockSupervisor;

    beforeEach(() => {
      mockSupervisor = {
        submit: vi.fn((prompt, opts) => ({ id: 'task-123', ...opts })),
      };
      engine = new AutomationEngine({ supervisor: mockSupervisor });
    });

    it('should execute agent action with supervisor', async () => {
      const executedSpy = vi.fn();
      engine.on('rule:executed', executedSpy);

      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: {
          type: 'agent',
          agent: 'test-agent',
          prompt: 'Process event {{type}}',
          priority: 10,
        },
      };
      const event = { type: 'file:modified', path: '/test.js' };

      await engine._executeRule(rule, event);

      expect(mockSupervisor.submit).toHaveBeenCalledWith(
        'Process event file:modified',
        expect.objectContaining({
          agent: 'test-agent',
          priority: 10,
          metadata: { ruleId: 'r1', eventType: 'file:modified' },
        })
      );
      expect(executedSpy).toHaveBeenCalledWith({
        ruleId: 'r1',
        taskId: 'task-123',
        event,
      });
      expect(engine.executionLog).toHaveLength(1);
      expect(engine.executionLog[0].status).toBe('submitted');
    });

    it('should not execute agent action without supervisor', async () => {
      const noSupervisorEngine = new AutomationEngine();
      const executedSpy = vi.fn();
      noSupervisorEngine.on('rule:executed', executedSpy);

      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'agent', agent: 'test-agent', prompt: 'Test' },
      };
      const event = { type: 'test' };

      await noSupervisorEngine._executeRule(rule, event);

      expect(executedSpy).not.toHaveBeenCalled();
      expect(noSupervisorEngine.executionLog[0].status).toBe('unknown_action_type');
    });

    it('should execute notify action', async () => {
      const notifySpy = vi.fn();
      engine.on('rule:notify', notifySpy);

      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: {
          type: 'notify',
          message: 'Alert: {{type}} in {{path}}',
          channel: 'slack',
        },
      };
      const event = { type: 'error', path: '/src/app.js' };

      await engine._executeRule(rule, event);

      expect(notifySpy).toHaveBeenCalledWith({
        ruleId: 'r1',
        message: 'Alert: error in /src/app.js',
        channel: 'slack',
        event,
      });
      expect(engine.executionLog[0].status).toBe('notified');
    });

    it('should execute webhook action', async () => {
      const webhookSpy = vi.fn();
      engine.on('rule:webhook', webhookSpy);

      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'webhook', url: 'https://example.com/webhook' },
      };
      const event = { type: 'deploy', status: 'success' };

      await engine._executeRule(rule, event);

      expect(webhookSpy).toHaveBeenCalledWith({
        ruleId: 'r1',
        url: 'https://example.com/webhook',
        payload: event,
      });
      expect(engine.executionLog[0].status).toBe('webhook_sent');
    });

    it('should handle unknown action type', async () => {
      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'unknown' },
      };
      const event = { type: 'test' };

      await engine._executeRule(rule, event);

      expect(engine.executionLog[0].status).toBe('unknown_action_type');
    });

    it('should request approval when required', async () => {
      const mockApprovalHandler = vi.fn().mockResolvedValue(true);
      engine.approvalHandler = mockApprovalHandler;

      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'notify', message: 'Test' },
        requiresApproval: true,
      };
      const event = { type: 'test' };

      await engine._executeRule(rule, event);

      expect(mockApprovalHandler).toHaveBeenCalledWith(rule, event);
      expect(engine.executionLog[0].status).toBe('notified');
    });

    it('should skip execution when approval denied', async () => {
      const mockApprovalHandler = vi.fn().mockResolvedValue(false);
      engine.approvalHandler = mockApprovalHandler;
      const notifySpy = vi.fn();
      engine.on('rule:notify', notifySpy);

      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'notify', message: 'Test' },
        requiresApproval: true,
      };
      const event = { type: 'test' };

      await engine._executeRule(rule, event);

      expect(mockApprovalHandler).toHaveBeenCalledWith(rule, event);
      expect(notifySpy).not.toHaveBeenCalled();
      expect(engine.executionLog[0].status).toBe('denied');
    });

    it('should skip execution when no approval handler', async () => {
      const noHandlerEngine = new AutomationEngine();
      const notifySpy = vi.fn();
      noHandlerEngine.on('rule:notify', notifySpy);

      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'notify', message: 'Test' },
        requiresApproval: true,
      };
      const event = { type: 'test' };

      await noHandlerEngine._executeRule(rule, event);

      expect(notifySpy).not.toHaveBeenCalled();
      expect(noHandlerEngine.executionLog[0].status).toBe('skipped_no_approver');
    });

    it('should handle execution errors', async () => {
      const errorSpy = vi.fn();
      engine.on('rule:error', errorSpy);

      mockSupervisor.submit = vi.fn(() => {
        throw new Error('Submit failed');
      });

      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'agent', agent: 'test', prompt: 'Test' },
      };
      const event = { type: 'test' };

      await engine._executeRule(rule, event);

      expect(errorSpy).toHaveBeenCalledWith({
        ruleId: 'r1',
        error: 'Submit failed',
      });
      expect(engine.executionLog[0].status).toBe('error');
      expect(engine.executionLog[0].error).toBe('Submit failed');
    });

    it('should set cooldown timestamp', async () => {
      const rule = {
        id: 'r1',
        trigger: { type: 'test' },
        action: { type: 'notify', message: 'Test' },
        cooldownMs: 5000,
      };
      const event = { type: 'test' };

      const beforeTime = Date.now();
      await engine._executeRule(rule, event);
      const afterTime = Date.now();

      const cooldownTime = engine.cooldowns.get('r1');
      expect(cooldownTime).toBeGreaterThanOrEqual(beforeTime);
      expect(cooldownTime).toBeLessThanOrEqual(afterTime);
    });
  });

  describe('_interpolateTemplate', () => {
    let engine;

    beforeEach(() => {
      engine = new AutomationEngine();
    });

    it('should perform simple substitution', () => {
      const template = 'Event type: {{type}}';
      const event = { type: 'file:modified' };

      const result = engine._interpolateTemplate(template, event);

      expect(result).toBe('Event type: file:modified');
    });

    it('should perform nested path substitution', () => {
      const template = 'User: {{user.profile.name}}';
      const event = { user: { profile: { name: 'Alice' } } };

      const result = engine._interpolateTemplate(template, event);

      expect(result).toBe('User: Alice');
    });

    it('should handle multiple substitutions', () => {
      const template = '{{type}} in {{path}} by {{user}}';
      const event = { type: 'error', path: '/src/app.js', user: 'bob' };

      const result = engine._interpolateTemplate(template, event);

      expect(result).toBe('error in /src/app.js by bob');
    });

    it('should leave placeholder when value missing', () => {
      const template = 'Status: {{status}}';
      const event = { type: 'test' };

      const result = engine._interpolateTemplate(template, event);

      expect(result).toBe('Status: {{status}}');
    });

    it('should return empty string for null template', () => {
      const result = engine._interpolateTemplate(null, { type: 'test' });

      expect(result).toBe('');
    });

    it('should return empty string for undefined template', () => {
      const result = engine._interpolateTemplate(undefined, { type: 'test' });

      expect(result).toBe('');
    });

    it('should convert non-string values to strings', () => {
      const template = 'Count: {{count}}, Active: {{active}}';
      const event = { count: 42, active: true };

      const result = engine._interpolateTemplate(template, event);

      expect(result).toBe('Count: 42, Active: true');
    });

    it('should handle template without placeholders', () => {
      const template = 'Static message';
      const event = { type: 'test' };

      const result = engine._interpolateTemplate(template, event);

      expect(result).toBe('Static message');
    });
  });

  describe('_logExecution', () => {
    let engine;

    beforeEach(() => {
      engine = new AutomationEngine({ maxLogEntries: 3 });
    });

    it('should add entry to execution log', () => {
      const rule = { id: 'r1' };
      const event = { type: 'test' };

      engine._logExecution(rule, event, 'submitted');

      expect(engine.executionLog).toHaveLength(1);
      expect(engine.executionLog[0]).toMatchObject({
        ruleId: 'r1',
        eventType: 'test',
        status: 'submitted',
      });
      expect(engine.executionLog[0].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('should include extra fields', () => {
      const rule = { id: 'r1' };
      const event = { type: 'test' };

      engine._logExecution(rule, event, 'error', { error: 'Failed' });

      expect(engine.executionLog[0]).toMatchObject({
        ruleId: 'r1',
        eventType: 'test',
        status: 'error',
        error: 'Failed',
      });
    });

    it('should respect maxLogEntries cap', () => {
      const rule = { id: 'r1' };
      const event = { type: 'test' };

      engine._logExecution(rule, event, 'status1');
      engine._logExecution(rule, event, 'status2');
      engine._logExecution(rule, event, 'status3');
      engine._logExecution(rule, event, 'status4');

      expect(engine.executionLog).toHaveLength(3);
      expect(engine.executionLog[0].status).toBe('status2');
      expect(engine.executionLog[1].status).toBe('status3');
      expect(engine.executionLog[2].status).toBe('status4');
    });

    it('should include timestamp in ISO format', () => {
      const rule = { id: 'r1' };
      const event = { type: 'test' };

      engine._logExecution(rule, event, 'submitted');

      const timestamp = engine.executionLog[0].timestamp;
      expect(timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });
  });
});
