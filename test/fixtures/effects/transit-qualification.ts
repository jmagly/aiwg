// Extend the synthetic TLS signer with the exact safe qualification endpoints.
import type { transitHttpsFixture } from './transit-https.js';
export function enableTransitQualificationFixture(fixture: Awaited<ReturnType<typeof transitHttpsFixture>>, fault = '') {
  fixture.state.intercept = (path, response) => {
    const send = (status: number, json = {}) => { response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json)); return true; };
    if (path === '/v1/sys/health?help=1') return send(200, { openapi: { info: { title: fault === 'identity' ? 'Vault API' : 'OpenBao API', version: '2.7.3' } } });
    if (path.includes('/export/') || path.endsWith('/config') || path.endsWith('/aiwg-qualification-other')) return send(fault === 'acl' ? 400 : 403);
    return false;
  };
}
