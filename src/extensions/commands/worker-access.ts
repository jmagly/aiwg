// Model selection and signed access profile discovery definitions.
import type { CommandMetadata, Extension } from '../types.js';

export const modelsCommand: Extension = {
  id: 'models',
  type: 'command',
  name: 'Models',
  description: 'Audit, resolve, validate, migrate, and safely update model policy',
  version: '1.0.0',
  capabilities: ['cli', 'models', 'audit', 'configuration'],
  keywords: ['models', 'model policy', 'tier', 'audit', 'resolve', 'migrate'],
  category: 'catalog',
  platforms: { generic: 'full' },
  deployment: { pathTemplate: '.{platform}/commands/{id}.md', core: true },
  metadata: {
    type: 'command',
    template: 'utility',
    argumentHint: '<audit|list|resolve|set-default|set|validate|migrate> [options]',
    allowedTools: ['Read', 'Write', 'Glob'],
  } satisfies CommandMetadata,
};

export const rolesCommand: Extension = {
  id: 'roles', type: 'command', name: 'Access Roles',
  description: 'Compile and verify signed OpsRole and WorkflowRole agent access profiles',
  version: '1.0.0', capabilities: ['cli', 'roles', 'authorization', 'workers'],
  keywords: ['roles', 'OpsRole', 'WorkflowRole', 'signed', 'access profile', 'compile'],
  category: 'utility', platforms: { generic: 'full' },
  deployment: { pathTemplate: '.{platform}/commands/{id}.md', core: true },
  metadata: { type: 'command', template: 'utility',
    argumentHint: 'compile <role.yaml> --agent <id> --repo <slug> --environment <name> --grant-id <id> --output <bundle.json> | compile <role.yaml> --preview | verify --bundle <bundle.json> --agent <id> --repo <slug> --environment <name>',
    allowedTools: ['Read', 'Bash'],
  } satisfies CommandMetadata,
};
