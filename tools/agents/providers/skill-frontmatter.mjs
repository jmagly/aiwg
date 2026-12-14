// Resolve the shared safe skill header recovery for source and packaged deployments.
import { importImpl } from '../../_resolve-impl.mjs';
const { normalizeSkillFrontmatter } = await importImpl(import.meta.url, 'utils/skill-frontmatter.mjs');
export { normalizeSkillFrontmatter };
