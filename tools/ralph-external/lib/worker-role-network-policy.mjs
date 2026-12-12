// Outbound targets must be ordinary global unicast addresses. No environment bypass.
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
export const ROLE_PROXY_SOURCE = '/__aiwg_role_launch_proxy__';
export const ROLE_PROXY_TARGET = '/run/aiwg-role/egress.sock';
export const proxyVariables = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
export function requireDirectRoleEgress(environment) {
  if (proxyVariables.some(name => environment[name])) throw new Error('Role egress refuses inherited host proxy variables; upstream proxies are unsupported');
}
function ipv4(address) {
  return address.split('.').reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
}
function ipv6(address) {
  let value = address.toLowerCase();
  if (value.includes('.')) value = value.replace(/(?:\d+\.){3}\d+$/, suffix => {
    const number = ipv4(suffix); return `${(number >> 16n).toString(16)}:${(number & 65535n).toString(16)}`;
  });
  const [left, right] = value.split('::'), head = left ? left.split(':') : [], tail = right ? right.split(':') : [];
  const parts = right === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  return parts.reduce((number, part) => (number << 16n) | BigInt(`0x${part}`), 0n);
}
const inRange = (value, base, bits, width) => value >> BigInt(width - bits) === base >> BigInt(width - bits);
const private4 = [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]];
function key(address) {
  const family = isIP(address);
  return family === 4 ? `4:${ipv4(address)}` : family === 6 && !address.includes('%') ? `6:${ipv6(address)}` : '';
}
export function roleAddressAllowed(address, interfaces = networkInterfaces()) {
  const family = isIP(address);
  if (!family || address.includes('%')) return false;
  const value = family === 4 ? ipv4(address) : ipv6(address);
  if (family === 4) {
    if (private4.some(([base, bits]) => inRange(value, ipv4(base), bits, 32))) return false;
  } else {
    // Only 2000::/3 global unicast. This also rejects mapped/compatible IPv4,
    // well-known and local-use NAT64, ULA, multicast, link/site-local and zones.
    if (!inRange(value, ipv6('2000::'), 3, 128)) return false;
    // Refuse transition/translation and non-global special-purpose blocks.
    if ([['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]
      .some(([base, bits]) => inRange(value, ipv6(base), bits, 128))) return false;
  }
  return !Object.values(interfaces).flat().some(entry => entry && key(entry.address) === key(address));
}
export function parseRoleConnect(header) {
  const line = header.split('\r\n', 1)[0];
  const match = /^CONNECT (\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9.-]{1,253}):([0-9]{1,5}) HTTP\/1\.[01]$/.exec(line);
  if (!match) throw new Error('CONNECT host:port required; plain HTTP requests are unsupported');
  const host = match[1].startsWith('[') ? match[1].slice(1, -1) : match[1], port = Number(match[2]);
  if (!port || port > 65535) throw new Error('Invalid CONNECT port');
  return { host, port };
}
