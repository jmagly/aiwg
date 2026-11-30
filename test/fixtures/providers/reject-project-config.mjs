// Fail fresh shell helpers that load project configuration for path-only work.
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    if (/\/config\/aiwg-config\.(?:js|ts)$/.test(url)) {
      throw new Error('Raw shell path checks must not load project configuration');
    }
    return nextLoad(url, context);
  },
});
