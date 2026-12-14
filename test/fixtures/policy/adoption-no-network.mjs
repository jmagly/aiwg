// Fails the executable smoke test visibly if any network API is reached.
import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
let attempted = false;
const refuse = () => { attempted = true; throw new Error('ADOPTION_NETWORK_ATTEMPT'); };
net.connect = net.createConnection = net.Socket.prototype.connect = refuse;
tls.connect = http.request = http.get = https.request = https.get = refuse;
dns.lookup = dns.resolve = refuse;
globalThis.fetch = refuse;
syncBuiltinESMExports();
process.on('exit', () => { if (attempted) process.stderr.write('ADOPTION_NETWORK_ATTEMPT\n'); });
