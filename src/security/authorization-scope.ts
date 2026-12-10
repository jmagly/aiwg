// Authorization dimensions use the same prefix-pattern subset rule as artifact namespaces.
import { dimensionContains } from './artifact-trust.js';

export interface AuthorizationDelegationScope {
  tiers: Array<'standard' | 'administrative' | 'break-glass'>;
  categories: string[];
  repos: string[];
  environments: string[];
  resources: string[];
}
const dimensions = ['tiers', 'categories', 'repos', 'environments', 'resources'] as const;

export function assertAuthorizationScope(value: AuthorizationDelegationScope): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !dimensions.includes(key as typeof dimensions[number]))) {
    throw new Error('invalid authorization delegation scope');
  }
  for (const field of dimensions) {
    const values = value[field];
    if (!Array.isArray(values) || !values.length || new Set(values).size !== values.length
      || values.some(item => typeof item !== 'string' || !item.trim() || item.length > 512
        || (field === 'tiers' ? !['standard', 'administrative', 'break-glass'].includes(item)
          : !/^[^*?\[\]{}\\\s]+\*?$|^\*$/.test(item)))) {
      throw new Error(`invalid authorization delegation scope ${field}`);
    }
  }
}

export function authorizationScopeContains(parent: AuthorizationDelegationScope, child: AuthorizationDelegationScope): boolean {
  return dimensions.every(field => dimensionContains(parent[field], child[field]));
}
