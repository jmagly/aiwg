// Exercise offline host exposure and hardening skills with sanitized captures.
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const fixtures = resolve('test/fixtures/host-exposure');
const exposure = resolve('agentic/code/frameworks/forensics-complete/skills/exposure-analysis/scripts/analyze.mjs');
const hardening = resolve('agentic/code/frameworks/security-engineering/skills/host-hardening/scripts/check.mjs');
const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function capture() {
  const read = name => readFileSync(join(fixtures, name), 'utf8');
  return {
    host: 'fixture-cache', capturedAt: '2026-11-01T00:00:00Z', ingressInterface: 'eth0',
    vpnAddresses: ['10.8.0.2'], cdnRanges: ['192.0.2.0/24'],
    ss: read('ss.txt'), iptables4: read('iptables-save.txt'),
    iptables6: read('ip6tables-save.txt'), ufw: read('ufw.txt'), docker: read('docker.json'),
  };
}
function run(script, snapshot, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'aiwg-exposure-'));
  dirs.push(dir);
  const input = join(dir, 'snapshot.json');
  writeFileSync(input, JSON.stringify(snapshot));
  const result = spawnSync(process.execPath, [script, '--snapshot', input, ...extra], {
    cwd: dir, encoding: 'utf8', timeout: 20_000,
  });
  return { ...result, dir, report: result.stdout.trim() ? JSON.parse(result.stdout) : undefined };
}
const codes = report => report.findings.map(finding => finding.code);

describe('exposure reconstruction', () => {
  it('traces Docker reachability despite a UFW deny and hashes captures', () => {
    const result = run(exposure, capture());
    expect(result.status, result.stderr).toBe(2);
    expect(result.report.exposures).toContainEqual(expect.objectContaining({
      port: 6379, family: 4, verdict: 'internet-reachable via Docker',
      path: expect.arrayContaining(['nat/PREROUTING', 'nat/DOCKER', 'filter/FORWARD', 'filter/DOCKER-USER', 'filter/DOCKER']),
    }));
    expect(codes(result.report)).toEqual(expect.arrayContaining(['docker-ufw-bypass', 'empty-docker-user', 'missing-bind']));
    expect(result.report.evidence.ss.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.report.capturedAt).toBe('2026-11-01T00:00:00Z');
    expect(readdirSync(result.dir)).toEqual(['snapshot.json']);
  });
  it('correlates rules with listeners, CDN scope, shadowing and IPv6', () => {
    const { report } = run(exposure, capture());
    expect(codes(report)).toEqual(expect.arrayContaining(['stale-rule', 'over-broad-cdn', 'shadowed-rule', 'v4-v6-asymmetry']));
    expect(report.findings).toContainEqual(expect.objectContaining({ code: 'stale-rule', port: 5432 }));
    expect(report.rules.some(rule => rule.family === 6)).toBe(true);
    expect(report.listeners.map(listener => listener.scope)).toEqual(expect.arrayContaining(['loopback', 'vpn', 'all-interfaces']));
  });
  it('honors a DOCKER-USER drop before Docker accept', () => {
    const data = capture();
    data.iptables4 = data.iptables4.replace('-A FORWARD', '-A DOCKER-USER -p tcp --dport 6379 -j DROP\n-A FORWARD');
    const { report } = run(exposure, data);
    expect(report.exposures.find(entry => entry.port === 6379).verdict).toBe('blocked on captured host path');
    expect(codes(report)).not.toContain('docker-ufw-bypass');
  });
  it.each(['-A FORWARD -m mystery --unknown yes -j ACCEPT', '-A FORWARD -j MISSING'])('reports unknown rather than proving reachability for %s', rule => {
    const data = capture();
    data.iptables4 = data.iptables4.replace('-A FORWARD -j DOCKER-USER', rule + '\n-A FORWARD -j DOCKER-USER');
    expect(run(exposure, data).report.exposures[0].verdict).toBe('unknown');
  });
  it('requires actual DNAT evidence and never treats missing IPv6 as closed', () => {
    const data = capture();
    data.iptables4 = data.iptables4.replace('-A DOCKER -p tcp --dport 6379 -j DNAT --to-destination 172.18.0.2:6379', '');
    delete data.iptables6;
    const { report } = run(exposure, data);
    expect(report.exposures[0].verdict).toBe('unknown');
    expect(codes(report)).toContain('missing-ipv6-evidence');
  });
  it('maps direct host listeners to INPUT policy and reports unmatched rule evidence', () => {
    const { report } = run(exposure, capture());
    expect(report.hostExposures).toContainEqual(expect.objectContaining({ port: 22, family: 6, verdict: 'accepted on captured host path' }));
    expect(report.rules.find(rule => rule.port === '5432').listenerMatches).toEqual([]);
  });
  it('stops on changed evidence when collection hashes are supplied', () => {
    const data = capture();
    data.hashes = { ss: '0'.repeat(64) };
    const result = run(exposure, data);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/integrity mismatch.*ss/i);
  });
  it('traces IPv6 Docker publishing and does not assume an INPUT deny protects it', () => {
    const data = capture();
    data.iptables6 = data.iptables4.replaceAll('172.18.0.2', '2001:db8:2::2').replaceAll('/32', '/128')
      .replace('--to-destination 2001:db8:2::2:6379', '--to-destination [2001:db8:2::2]:6379');
    const docker = JSON.parse(data.docker);
    docker[0].NetworkSettings.Ports['6379/tcp'][0].HostIp = '::';
    docker[0].NetworkSettings.Networks.bridge.GlobalIPv6Address = '2001:db8:2::2';
    data.docker = JSON.stringify(docker);
    expect(run(exposure, data).report.exposures).toContainEqual(expect.objectContaining({ family: 6, verdict: 'internet-reachable via Docker' }));
  });
  it('fails conservatively for native nftables or earlier raw hooks', () => {
    const data = capture();
    data.nftables = 'table inet filter { }';
    expect(run(exposure, data).report.exposures[0].verdict).toBe('unknown');
    delete data.nftables;
    data.iptables4 = '*raw\n:PREROUTING ACCEPT [0:0]\nCOMMIT\n' + data.iptables4;
    expect(run(exposure, data).report.exposures[0].verdict).toBe('unknown');
  });
  it.each(['192.0.2.80', '2001:db8:1234::80'])('rejects closed proof from allowlisted probe %s', source => {
    const data = capture();
    data.iptables6 = data.iptables6.replace('COMMIT\n*filter', 'COMMIT\n*filter')
      .replace(':INPUT ACCEPT [0:0]', ':INPUT DROP [0:0]\n-A INPUT -s 2001:db8:1234::/48 -j ACCEPT');
    data.external = [{ source, port: 6379, protocol: 'tcp', result: 'closed' }];
    const verification = run(exposure, data).report.external[0];
    expect(verification.provesClosed).toBe(false);
    expect(verification.reason).toMatch(/allowlist/i);
  });
  it('does not report PASS when an allowlisted probe is the only external evidence', () => {
    const data = capture();
    data.external = [{ source: '192.0.2.80', port: 6379, protocol: 'tcp', result: 'closed' }];
    expect(codes(run(exposure, data).report)).toContain('allowlisted-vantage');
  });
  it('does not generalize a clean external closed result beyond its vantage', () => {
    const data = capture();
    data.external = [{ source: '198.51.100.80', port: 6379, protocol: 'tcp', result: 'closed' }];
    const verification = run(exposure, data).report.external[0];
    expect(verification.provesClosed).toBe(false);
    expect(verification.reason).toMatch(/vantage/i);
  });
});

describe('exposure reconstruction: rule matching details', () => {
  const minimal = overrides => ({ host: 'fixture-min', capturedAt: '2026-11-01T00:00:00Z', ingressInterface: 'eth0', docker: '[]', ...overrides });
  const header = 'Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port Process\n';
  const byPort = (items, port, family) => items.find(item => item.port === port && (family === undefined || item.family === family));
  it('matches protocol, connection state, LOG targets, destinations and chain loops exactly', () => {
    const { report } = run(exposure, minimal({
      ss: header + ['0.0.0.0:53', '0.0.0.0:80', '0.0.0.0:8080', '0.0.0.0:9000', '203.0.113.5:443', '203.0.113.5:444']
        .map(endpoint => `tcp LISTEN 0 128 ${endpoint} 0.0.0.0:*`).join('\n') + '\n',
      iptables4: ['*filter', ':INPUT DROP [0:0]', ':FORWARD DROP [0:0]', ':LOOP - [0:0]',
        '-A INPUT -p udp --dport 53 -j ACCEPT',
        '-A INPUT -p tcp -m conntrack --ctstate ESTABLISHED --dport 80 -j ACCEPT',
        '-A INPUT -p tcp --dport 8080 -j LOG',
        '-A INPUT -p tcp --dport 8080 -j ACCEPT',
        '-A INPUT -p tcp --dport 9000 -j LOOP',
        '-A INPUT -d 203.0.113.5/32 -p tcp --dport 443 -j ACCEPT',
        '-A INPUT -d 203.0.113.9/32 -p tcp --dport 444 -j ACCEPT',
        '-A LOOP -j LOOP', 'COMMIT', ''].join('\n'),
      iptables6: '*filter\n:INPUT DROP [0:0]\nCOMMIT\n',
    }));
    const verdict = port => byPort(report.hostExposures, port, 4).verdict;
    expect(verdict(53)).toBe('blocked on captured host path'); // UDP accept must not admit a TCP listener
    expect(verdict(80)).toBe('blocked on captured host path'); // ESTABLISHED-only accept does not admit new connections
    expect(verdict(8080)).toBe('accepted on captured host path'); // LOG is non-terminal
    expect(verdict(9000)).toBe('unknown'); // a jump loop is not proof of anything
    expect(verdict(443)).toBe('accepted on captured host path'); // listener address matches -d
    expect(verdict(444)).toBe('blocked on captured host path'); // listener address differs from -d
  });
  it('classifies listener scopes and owners from ss output', () => {
    const { report } = run(exposure, minimal({
      ss: header + [
        'tcp LISTEN 0 128 172.20.0.1:5000 0.0.0.0:* users:(("app",pid=1,fd=1))',
        'tcp LISTEN 0 128 [::1]:5001 [::]:*',
        'tcp LISTEN 0 128 8.8.8.8:5002 0.0.0.0:*',
        'tcp LISTEN 0 128 127.0.0.1:5003 0.0.0.0:*',
        'tcp LISTEN 0 128 [fd00::1]:5004 [::]:*', ''].join('\n'),
      iptables4: '*filter\n:INPUT DROP [0:0]\nCOMMIT\n', iptables6: '*filter\n:INPUT DROP [0:0]\nCOMMIT\n',
    }));
    const scopes = Object.fromEntries(report.listeners.map(listener => [listener.port, listener.scope]));
    expect(scopes).toEqual({ 5000: 'private', 5001: 'loopback', 5002: 'public', 5003: 'loopback', 5004: 'private' });
    expect(byPort(report.listeners, 5000).owner).toBe('"app",pid=1,fd=1');
    expect(byPort(report.listeners, 5001).owner).toBe('unknown');
  });
  it('does not call a rule stale when a wildcard-family listener uses its port, and flags public-source allow-all rules', () => {
    const data = capture();
    data.ss += 'tcp LISTEN 0 128 *:5432 *:* users:(("postgres",pid=1,fd=1))\n';
    data.iptables4 = data.iptables4.replace('-A INPUT -p tcp --dport 22 -j DROP',
      '-A INPUT -p tcp --dport 22 -j DROP\n-A INPUT -s 198.51.100.0/24 -j ACCEPT\n-A INPUT -s 10.0.0.0/8 -j ACCEPT');
    const { report } = run(exposure, data);
    expect(report.findings.filter(finding => finding.code === 'stale-rule' && finding.port === 5432)).toEqual([]);
    const broad = report.findings.filter(finding => finding.code === 'over-broad-source');
    expect(broad.map(finding => finding.rule)).toEqual(['-A INPUT -s 198.51.100.0/24 -j ACCEPT']);
    expect(report.findings.filter(finding => finding.code === 'over-broad-cdn')).toHaveLength(1);
  });
  it.each([['127.0.0.1', 'loopback'], ['10.8.0.2', 'vpn']])('treats a Docker publish bound to %s as a restricted bind, not internet-reachable', (address, expectedScope) => {
    const data = capture();
    const docker = JSON.parse(data.docker);
    docker[0].NetworkSettings.Ports['6379/tcp'][0].HostIp = address;
    data.docker = JSON.stringify(docker);
    const { report } = run(exposure, data);
    expect(report.exposures[0]).toMatchObject({ address, scope: expectedScope, verdict: 'restricted bind; routing requires review' });
    expect(codes(report)).not.toContain('docker-ufw-bypass');
  });
  it('derives docker-ufw-bypass from a UFW deny alone, and only when UFW denies that port', () => {
    const data = capture();
    data.iptables4 = data.iptables4.replace('-A INPUT -p tcp --dport 6379 -j DROP\n', '');
    expect(codes(run(exposure, data).report)).toContain('docker-ufw-bypass');
    data.ufw = data.ufw.replace('6379/tcp DENY IN Anywhere', '6379/tcp ALLOW IN Anywhere');
    expect(codes(run(exposure, data).report)).not.toContain('docker-ufw-bypass');
  });
  it('reports each missing evidence class, UNKNOWN status and exit 3 when nothing else is wrong', () => {
    const result = run(exposure, { host: 'fixture-empty', capturedAt: '2026-11-01T00:00:00Z' });
    expect(result.status).toBe(3);
    expect(codes(result.report).sort()).toEqual(['missing-docker-evidence', 'missing-ipv4-evidence', 'missing-ipv6-evidence', 'missing-listener-evidence']);
    expect(result.report.summary).toEqual({ status: 'UNKNOWN', failed: 0, unknown: 4 });
  });
  it('passes with exit 0 only when every evidence class is present and nothing is exposed', () => {
    const filter = '*filter\n:INPUT DROP [0:0]\n:FORWARD DROP [0:0]\nCOMMIT\n';
    const result = run(exposure, { host: 'fixture-clean', capturedAt: '2026-11-01T00:00:00Z', docker: '[]', iptables4: filter, iptables6: filter,
      ss: 'Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port Process\ntcp LISTEN 0 128 127.0.0.1:9090 0.0.0.0:*\n' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.report.summary).toEqual({ status: 'PASS', failed: 0, unknown: 0 });
    expect(result.report.findings).toEqual([]);
  });
  it('records whether each capture hash was matched or merely absent', () => {
    const data = capture();
    data.hashes = { ss: createHash('sha256').update(data.ss).digest('hex') };
    const { report, status } = run(exposure, data);
    expect(status).toBe(2);
    expect(report.evidence.ss.verification).toBe('matched supplied collection hash');
    expect(report.evidence.docker.verification).toBe('collection hash not supplied');
  });
  it('rejects unexpected command-line arguments', () => {
    const result = spawnSync(process.execPath, [exposure, '--snapshot'], { encoding: 'utf8', timeout: 20_000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage: analyze.mjs --snapshot');
    expect(result.stdout).toBe('');
  });
});

describe('read-only hardening', () => {
  it('flags short and long compose publishes without binds and preserves explicit IPv6 binds', () => {
    const result = run(hardening, capture(), ['--compose', join(fixtures, 'compose.yaml')]);
    expect(result.status, result.stderr).toBe(2);
    expect(result.report.findings.filter(finding => finding.code === 'missing-bind')).toHaveLength(2);
    expect(result.report.plan.backups).toContainEqual(expect.objectContaining({ file: join(fixtures, 'compose.yaml') }));
    expect(result.report.plan.diff).toContain('operator-reviewed private/VPN bind');
    expect(readdirSync(result.dir)).toEqual(['snapshot.json']);
  });
  it('produces dated backup and diff plans with SSH gates and named rechecks', () => {
    const data = capture();
    data.baseline = { ssh: { passwordAuthentication: 'yes', permitRootLogin: 'yes', maxAuthTries: 6 } };
    data.healthChecks = ['queue-ready', 'metrics-targets-up'];
    const { report } = run(hardening, data);
    expect(report.mode).toBe('read-only');
    expect(report.plan.backups).toContainEqual(expect.objectContaining({ action: 'operator-backup', datedSuffix: '2026-11-01T00-00-00Z' }));
    expect(report.plan.diff).toContain('-PasswordAuthentication yes');
    expect(report.plan.diff).toContain('+PasswordAuthentication no');
    expect(report.plan.gates).toEqual(expect.arrayContaining(['explicit operator authorization', 'verified key-based access', 'verified console break-glass access']));
    expect(report.plan.reverify).toEqual(expect.arrayContaining(['listeners', 'IPv4 firewall', 'IPv6 firewall', 'queue-ready', 'metrics-targets-up']));
    expect(report.plan.transaction).toMatchObject({
      operatorOnly: true, name: 'hardening-2026-11-01T00-00-00Z', rollbackDeadlineSeconds: 300,
      confirm: 'txn_confirm hardening-2026-11-01T00-00-00Z',
    });
    expect(report.plan.transaction.helper).toContain('/scripts/lib-deadman.sh');
    expect(report.plan.transaction.confirmationChecks).toContain('queue-ready');
    expect(report.plan.transaction.deadline).toContain('actual txn_begin time');
    expect(report.summary.status).toBe('FAIL');
    expect(report.checks.some(check => check.status === 'UNKNOWN')).toBe(true);
  });
  it('flags docker run publish variants and wildcard binds without reading the host', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aiwg-publish-'));
    dirs.push(dir);
    const commands = join(dir, 'commands.txt');
    writeFileSync(commands, ['docker run -p 6379:6379 cache', 'docker run --publish=9121:9121 exporter',
      'docker run -p127.0.0.1:6380:6379 cache', 'docker run -p "[::1]:6381:6379" cache', 'docker run -P cache',
      'docker run -p 0.0.0.0:80:80 web'].join('\n'));
    const { report } = run(hardening, capture(), ['--docker-run', commands]);
    expect(report.findings.filter(finding => finding.code === 'missing-bind')).toHaveLength(3);
    expect(report.findings.filter(finding => finding.code === 'wildcard-bind')).toHaveLength(1);
  });
  it('never passes a missing baseline and never creates backup files', () => {
    const result = run(hardening, capture());
    expect(result.report.summary.status).toBe('UNKNOWN');
    expect(result.status).toBe(3);
    expect(result.report.plan.backups).toEqual([]);
    expect(result.report.plan.transaction).toBeNull();
    expect(readdirSync(result.dir)).toEqual(['snapshot.json']);
  });
  it('rejects apply even with authorization and writes nothing', () => {
    const result = run(hardening, capture(), ['--apply', '--authorized']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/read-only.*operator/i);
    expect(readdirSync(result.dir)).toEqual(['snapshot.json']);
  });
  const compliant = () => ({
    ssh: { passwordAuthentication: 'no', permitRootLogin: 'no', maxAuthTries: 3, caTrustReviewed: true, authorizedKeysFromRestricted: true },
    firewall: { defaultDeny4: true, defaultDeny6: true, persistent: true },
    docker: { userGuard: true, afterVpn: true, liveRestore: true, explicitBinds: true },
    datastores: { authAcl: true, redisDangerousCommandsRestricted: true, postgresConnectionLogging: true, appRolesNotSuperuser: true },
    exporters: { privateBind: true, fixedTargets: true },
    audit: { rulesLoaded: true, retentionReviewed: true },
  });
  it('passes with exit 0 and no plan when every control is satisfied', () => {
    const data = capture();
    data.baseline = compliant();
    const result = run(hardening, data);
    expect(result.status, result.stderr).toBe(0);
    expect(result.report.summary).toEqual({ status: 'PASS', passed: 20, failed: 0, unknown: 0 });
    expect(result.report.plan.backups).toEqual([]);
    expect(result.report.plan.diff).toBe('');
    expect(result.report.plan.transaction).toBeNull();
  });
  it.each([[1, 'PASS'], [3, 'PASS'], [4, 'FAIL'], [0, 'FAIL'], [-1, 'FAIL'], [2.5, 'FAIL'], ['3', 'UNKNOWN']])('grades MaxAuthTries %j as %s', (value, status) => {
    const data = capture();
    data.baseline = compliant();
    data.baseline.ssh.maxAuthTries = value;
    const check = run(hardening, data).report.checks.find(entry => entry.id === 'ssh.maxAuthTries');
    expect(check.status).toBe(status);
  });
  it('requires a rollback transaction only for lockout-sensitive failures', () => {
    const data = capture();
    data.baseline = compliant();
    data.baseline.datastores.authAcl = false;
    const datastore = run(hardening, data);
    expect(datastore.status).toBe(2);
    expect(datastore.report.plan.transaction).toBeNull();
    expect(datastore.report.plan.diff).toBe('--- datastore configuration\n- control datastores.authAcl: failed\n+ recommendation: Require datastore authentication and least-privilege ACLs');
    data.baseline.datastores.authAcl = true;
    data.baseline.exporters.privateBind = false;
    expect(run(hardening, data).report.plan.transaction).toMatchObject({ operatorOnly: true, rollbackDeadlineSeconds: 300 });
  });
  it('reports host networking and wildcard publishes in Compose, including bracketed IPv6 and protocol suffixes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aiwg-compose-'));
    dirs.push(dir);
    const compose = join(dir, 'compose.yaml');
    writeFileSync(compose, ['services:', '  web:', '    network_mode: host', '  api:', '    ports:',
      '      - "0.0.0.0:80:80"', '      - "[::]:443:443"', '      - "127.0.0.1:53:53/udp"', '      - target: 8080', '        host_ip: 0.0.0.0', ''].join('\n'));
    const { report } = run(hardening, capture(), ['--compose', compose]);
    const summary = report.findings.map(finding => `${finding.code}@${finding.location}`);
    expect(summary).toEqual(['host-network@web', 'wildcard-bind@services.api.ports[0]', 'wildcard-bind@services.api.ports[1]', 'wildcard-bind@services.api.ports[3]']);
  });
});

// Required rules must accompany plugin skills outside the source checkout.
it.each([
  'agentic/code/plugins/security-engineering/rules/published-port-binding.md',
  'agentic/code/plugins/forensics/rules/evidence-integrity.md',
  'agentic/code/plugins/forensics/rules/non-destructive.md',
])('packages required rule %s', path => {
  expect(readFileSync(resolve(path), 'utf8')).toMatch(/Enforcement Level/);
});
