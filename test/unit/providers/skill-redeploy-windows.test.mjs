// Windows receipt normalization must not persist an immutable staging owner.
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { deploymentPathNormalizer } from '../../../tools/agents/providers/deployment-path-normalization.mjs';
import { canDeploySkill } from '../../../src/providers/skill-ownership.mjs';

it('promotes a JSON-escaped Windows owner and avoids the reported staging collision', () => {
  const temp = path.win32.join('C:\\Users\\Demo\\AppData\\Local\\Temp', 'aiwg-rule-deploy-example');
  const source = path.win32.join('C:\\project', '.aiwg', 'addons', 'demo');
  const frozen = path.win32.join(temp, 'local-input', '0');
  const normalize = deploymentPathNormalizer({ mappings: [], sourceMappings: [{ from: source, to: frozen }],
    snapshotRoot: path.win32.join(temp, 'corpus'), corpusRoot: 'C:\\aiwg',
    stage: path.win32.join(temp, 'project'), target: 'C:\\project' });
  const output = normalize(JSON.stringify({ skillSource: path.win32.join(frozen, 'skills', 'demo-skill'),
    managed: { 'SKILL.md': { hash: 'sha256:example' } } }));
  const receipt = JSON.parse(output);
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const allowed = canDeploySkill(receipt, path.win32.join(source, 'skills', 'demo-skill'));
  // Before the fix this emits exactly the temporary-owner collision in #474.
  expect(warning.mock.calls.flat().join('\n')).not.toContain('aiwg-rule-deploy-');
  expect(receipt.skillSource).toBe(path.win32.join(source, 'skills', 'demo-skill'));
  expect(allowed).toBe(true);
  warning.mockRestore();
});

it.each(['json', 'plain'])('normalizes Windows drive case and mixed separators in %s', format => {
  const normalize = deploymentPathNormalizer({ mappings: [], sourceMappings: [{
    from: 'D:\\Project\\.aiwg\\addons\\demo', to: 'C:\\Temp\\aiwg-rule-deploy-case\\local-input\\0',
  }] });
  const staged = 'c:\\TEMP/aiwg-rule-deploy-case\\local-input/0\\skills\\demo';
  const output = format === 'json' ? JSON.parse(normalize(JSON.stringify({ skillSource: staged }))).skillSource : normalize(staged);
  expect(output.replaceAll('\\', '/')).toBe('D:/Project/.aiwg/addons/demo/skills/demo');
});

it('uses a canonical staging alias for a Windows 8.3 TEMP path', () => {
  const short = 'C:\\Users\\DEMOU~1\\AppData\\Local\\Temp\\aiwg-rule-deploy-short\\local-input\\0';
  const long = short.replace('DEMOU~1', 'Demo User');
  const normalize = deploymentPathNormalizer({ mappings: [], sourceMappings: [{ from: 'D:\\project\\.aiwg\\addons\\demo', to: short }] },
    file => file === short ? long : file);
  expect(JSON.parse(normalize(JSON.stringify({ skillSource: `${long}\\skills\\demo` }))).skillSource)
    .toBe('D:\\project\\.aiwg\\addons\\demo\\skills\\demo');
});

it('recognizes Windows source identity across drive case and separators', () => {
  expect(canDeploySkill({ skillSource: 'c:\\PROJECT\\.aiwg\\addons\\demo\\skills\\demo' },
    'C:/project/.aiwg/addons/demo/skills/demo')).toBe(true);
});

it('normalizes all receipt source fields without changing its JSON layout', () => {
  const normalize = deploymentPathNormalizer({ mappings: [], sourceMappings: [{
    from: 'D:\\project\\.aiwg\\addons\\demo', to: 'C:\\Temp\\aiwg-rule-deploy-fields\\local-input\\0',
  }] });
  const json = '{ "skillSource": "C:\\\\Temp\\\\aiwg-rule-deploy-fields\\\\local-input\\\\0\\\\skills\\\\demo", "nested": { "flowSource": "C:\\\\Temp\\\\aiwg-rule-deploy-fields\\\\local-input\\\\0\\\\flows\\\\demo", "sourcePath": "C:\\\\Temp\\\\aiwg-rule-deploy-fields\\\\local-input\\\\0\\\\SKILL.md" } }';
  const output = normalize(json);
  expect(JSON.parse(output).nested.sourcePath).toBe('D:\\project\\.aiwg\\addons\\demo\\SKILL.md');
  expect(output).not.toContain('aiwg-rule-deploy-');
  expect(output).toMatch(/^\{ "skillSource": .* "nested": \{ "flowSource": .* \} \}$/);
});
