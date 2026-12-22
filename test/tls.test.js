// The server's certificate is always verified: the token must never reach a
// server that cannot prove who it is.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMatomoClient } from '../matomo-api.js';
import { FakeMatomo } from './fake-matomo.js';

let dir;
let matomo;
const file = name => join(dir, name);

function selfSigned(name, san) {
    execFileSync('openssl', [
        'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
        '-subj', `/CN=${name}`, '-addext', `subjectAltName=${san}`,
        '-keyout', file(`${name}.key`), '-out', file(`${name}.crt`)
    ], { stdio: 'ignore' });
    return { key: readFileSync(file(`${name}.key`)), cert: readFileSync(file(`${name}.crt`)) };
}

const start = tls => new FakeMatomo({ matomoUrl: 'https://prod.example.com/', idSite: 7, idContainer: 'a' }).start(tls);
const client = (server, caFile) => createMatomoClient({ host: server.url, token: 'secret', retryDelay: 1, caFile });

before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'matomo-tls-'));
    matomo = await start(selfSigned('local', 'IP:127.0.0.1'));
});

after(() => {
    matomo.stop();
    rmSync(dir, { recursive: true });
});

test('a certificate from an unknown authority is refused, at once and before the token is sent', async () => {
    await assert.rejects(client(matomo)('API.getMatomoVersion'), /after 1 attempt.*MATOMO_CA_FILE/);
    assert.equal(matomo.calls.length, 0);
});

test('the same certificate is accepted when its CA file is given', async () => {
    assert.deepEqual(await client(matomo, file('local.crt'))('API.getMatomoVersion'), { ran: 'API.getMatomoVersion' });
});

test('a trusted certificate for another host is refused', async () => {
    const other = await start(selfSigned('other', 'DNS:other.example.com'));
    try {
        await assert.rejects(client(other, file('other.crt'))('API.getMatomoVersion'), /certificate/i);
        assert.equal(other.calls.length, 0);
    } finally {
        other.stop();
    }
});

test('a CA file that cannot be read stops the server at startup', () => {
    const server = fileURLToPath(new URL('../matomo-mcp-client.js', import.meta.url));
    assert.throws(
        () => execFileSync(process.execPath, [server], {
            env: { MATOMO_HOST: 'https://matomo.example.com', MATOMO_TOKEN_AUTH: 'x', MATOMO_CA_FILE: file('missing.pem') }, stdio: 'pipe', timeout: 5000
        }),
        error => error.status === 1 && /MATOMO_CA_FILE/.test(String(error.stderr))
    );
});
