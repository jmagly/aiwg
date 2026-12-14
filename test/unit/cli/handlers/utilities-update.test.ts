/** Update delegation cases split from utilities.test.ts for the semantic audit (#2322). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HandlerContext } from '../../../../src/cli/handlers/types.js';

const { mockUseExecute, mockUpdateInstallation } = vi.hoisted(() => ({ mockUseExecute: vi.fn(), mockUpdateInstallation: vi.fn() }));
vi.mock('../../../../src/cli/handlers/use.js', () => ({ useHandler: { execute: mockUseExecute } }));
vi.mock('../../../../src/update/service.mjs', () => ({
  updateInstallation: mockUpdateInstallation,
}));
import { updateHandler } from '../../../../src/cli/handlers/update.js';

describe('Utility Command Handlers', () => {
  let mockContext: HandlerContext;
  const roots: string[] = [];
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseExecute.mockResolvedValue({ exitCode: 0 });
    mockUpdateInstallation.mockResolvedValue({ message: 'Updated test installation.' });
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-utilities-update-'));
    roots.push(cwd);
    mockContext = { args: [], rawArgs: [], cwd, frameworkRoot: cwd };
    const registry = path.join(cwd, '.aiwg', 'frameworks', 'registry.json');
    fs.mkdirSync(path.dirname(registry), { recursive: true });
    fs.writeFileSync(registry, JSON.stringify({ version: '1.0.0', created: '2026-01-13T00:00:00Z',
      frameworks: ['sdlc-complete', 'media-marketing-kit', 'team-tools-addon'].map(id => ({
        id, installed: '2026-01-13T00:00:00Z', version: '1.0.0',
      })),
    }));
  });
  afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));

  describe('updateHandler', () => {
    it('should have correct metadata', () => {
      expect(updateHandler.id).toBe('update');
      expect(updateHandler.category).toBe('maintenance');
      expect(updateHandler.aliases).toEqual(['-update', '--update', 'upgrade']);
      expect(updateHandler.name).toBe('Update');
      expect(updateHandler.description).toMatch(/update/i);
    });

    it('should check for updates and re-deploy installed frameworks', async () => {
      const { updateInstallation } = await import('../../../../src/update/service.mjs');

      const result = await updateHandler.execute(mockContext);

      expect(updateInstallation).toHaveBeenCalled();
      // Canonical frameworks use aliases; add-ons preserve their registry ID.
      expect(mockUseExecute).toHaveBeenCalledTimes(3);
      expect(mockUseExecute.mock.calls.map(call => call[0].args[0])).toEqual([
        'sdlc',
        'marketing',
        'team-tools-addon',
      ]);
      expect(result.exitCode).toBe(0);
    });

    it('should pass --provider to UseHandler when specified', async () => {
      mockContext.args = ['--provider', 'factory', '--skip-check'];

      await updateHandler.execute(mockContext);

      expect(mockUseExecute).toHaveBeenCalledTimes(3);
      expect(mockUseExecute.mock.calls.map(call => call[0].args)).toEqual([
        ['sdlc', '--provider', 'factory'],
        ['marketing', '--provider', 'factory'],
        ['team-tools-addon', '--provider', 'factory'],
      ]);
      // Every installed item should include --provider factory
      for (const call of mockUseExecute.mock.calls) {
        const ctx = call[0] as HandlerContext;
        expect(ctx.args).toContain('--provider');
        expect(ctx.args).toContain('factory');
      }
    });

    it('should deploy all when --all flag is passed', async () => {
      mockContext.args = ['--all', '--skip-check'];

      await updateHandler.execute(mockContext);

      // Should call UseHandler once with 'all'
      expect(mockUseExecute).toHaveBeenCalledTimes(1);
      const callCtx = mockUseExecute.mock.calls[0][0] as HandlerContext;
      expect(callCtx.args[0]).toBe('all');
    });

    it('should return dry run info when --dry-run is passed', async () => {
      mockContext.args = ['--dry-run', '--skip-check'];

      const result = await updateHandler.execute(mockContext);

      expect(result.exitCode).toBe(0);
      expect(mockUseExecute).not.toHaveBeenCalled();
    });

    it.each(['Network error', ''])('reports update failure after re-deploying the current version (%s)', async message => {
      const { updateInstallation } = await import('../../../../src/update/service.mjs');
      (updateInstallation as any).mockRejectedValueOnce(new Error(message));

      // Should still proceed with re-deployment
      const result = await updateHandler.execute(mockContext);

      expect(mockUseExecute).toHaveBeenCalled();
      expect(result.exitCode).toBe(1);
      expect(result.message).toContain('Refresh incomplete');
    });

    it('should fail safely on canonical installation drift', async () => {
      const { updateInstallation } = await import('../../../../src/update/service.mjs');
      const error = Object.assign(new Error('canonical root mismatch'), { code: 'AIWG_INSTALLATION_DRIFT' });
      (updateInstallation as any).mockRejectedValueOnce(error);

      const result = await updateHandler.execute(mockContext);

      expect(result.exitCode).toBe(78);
      expect(result.message).toContain('canonical root mismatch');
      expect(mockUseExecute).not.toHaveBeenCalled();
    });

    it('should skip update check when --skip-check is passed', async () => {
      const { updateInstallation } = await import('../../../../src/update/service.mjs');
      mockContext.args = ['--skip-check'];

      await updateHandler.execute(mockContext);

      expect(updateInstallation).not.toHaveBeenCalled();
      expect(mockUseExecute).toHaveBeenCalled();
    });

    it('should report failure when a framework fails to re-deploy', async () => {
      mockContext.args = ['--skip-check'];
      mockUseExecute
        .mockResolvedValueOnce({ exitCode: 0 })  // sdlc succeeds
        .mockResolvedValueOnce({ exitCode: 1 })  // marketing fails
        .mockResolvedValueOnce({ exitCode: 0 }); // add-on succeeds

      const result = await updateHandler.execute(mockContext);

      expect(result.exitCode).toBe(1);
      expect(result.message).toMatch(/marketing/);
    });
  });

});
