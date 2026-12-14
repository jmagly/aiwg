// Typed interface for the shared runtime YAML frontmatter helpers.
export function splitFrontmatter(content: string): { frontmatter: string | null; body: string };
export function parseYamlMetadata(frontmatter: string): Record<string, any>;
export function repairYamlFields(frontmatter: string, keys: string[]): string;
export function yamlScalar(value: unknown, original?: string): string;
export function yamlField(frontmatter: string, key: string, fallback?: string): string;
export function replaceYamlField(frontmatter: string, key: string, value: unknown): string;
export function preserveDescription(original: string, transformed: string): string;
