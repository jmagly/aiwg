import type { Extension } from '../types.js';
export const hooksCommand: Extension = {
  id: 'hooks', type: 'command', name: 'Hooks', description: 'Install reviewed provider or Git hooks', version: '1.0.0',
  capabilities: ['cli', 'hooks'], keywords: ['hooks', 'install', 'authorization'], category: 'maintenance',
  metadata: { type: 'command', template: 'utility', argumentHint: 'install [options]', allowedTools: ['Read', 'Write', 'Bash'] },
  platforms: { generic: 'full' }, deployment: { pathTemplate: '.{platform}/commands/{id}.md', core: false },
};
