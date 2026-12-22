// HTTP client for the Matomo API, plus the rule of what counts as a read.

import fetch from 'node-fetch';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import tls from 'node:tls';

// The server's certificate is always verified: the token can publish code, so it
// must not reach a server that cannot prove who it is. Trusted are Node's own
// authorities, the ones of the operating system (where a company's internal
// authority usually is) and the ones in caFile. There is no way to turn it off:
// for a self-signed certificate, caFile is that certificate.
function trustedAuthorities(caFile) {
    // Before Node 22.15 there is no getCACertificates, so no system store.
    const known = tls.getCACertificates
        ? [...tls.getCACertificates('default'), ...tls.getCACertificates('system')]
        : [...tls.rootCertificates];
    return [...new Set(known), ...(caFile ? [readCaFile(caFile)] : [])];
}

export function readCaFile(path) {
    const pem = readFileSync(path, 'utf8');
    if (!pem.includes('-----BEGIN CERTIFICATE-----')) throw new Error('it has no PEM certificate');
    return pem;
}

const isCertificateError = error => /^(UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_|CERT_|ERR_TLS_CERT_)/.test(error.code || '');

// Only these method names are reads. Anything else is treated as a write: it is
// never retried and matomo_batch refuses it. The list says what is allowed, so an
// unknown method is refused instead of let through.
const READ_METHOD = /^[A-Za-z0-9]+\.(get|is|has|export)([A-Z][A-Za-z0-9]*)?$/;

export function isReadMethod(method) {
    return typeof method === 'string' && READ_METHOD.test(method);
}

// Names that would change which method a sub-request runs, or as whom.
const RESERVED_PARAMS = new Set(['method', 'module', 'action', 'format', 'token_auth', 'force_api_session', 'urls']);
// PHP strips leading spaces and rewrites dots in parameter names, so " method"
// arrives as "method". Only plain names pass.
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\[[A-Za-z0-9_]*\])*$/;

// The sub-requests of API.getBulkRequest. Reads only.
export function buildBulkParams(calls) {
    const subParams = {};
    calls.forEach((call, i) => {
        if (!call || !call.method) {
            throw new Error(`calls[${i}].method is required`);
        }
        if (!isReadMethod(call.method) || call.method === 'API.getBulkRequest') {
            throw new Error(`calls[${i}].method "${call.method}" is refused: matomo_batch runs read methods only (get, is, has, export)`);
        }
        const params = call.params || {};
        for (const name of Object.keys(params)) {
            if (!PARAM_NAME.test(name) || RESERVED_PARAMS.has(name.split('[')[0].toLowerCase())) {
                throw new Error(`calls[${i}].params: "${name}" is not allowed`);
            }
        }
        const sub = new URLSearchParams(encodeParams(params));
        sub.set('method', call.method);
        subParams[`urls[${i}]`] = sub.toString();
    });
    return subParams;
}

// Flattens nested values into the form PHP reads: parameters[eventName]=x.
// Booleans go as 1/0, because PHP reads the text "false" as true.
// Empty arrays and null are left out: the API falls back to its own default.
export function encodeParams(params) {
    const out = {};
    const add = (name, value) => {
        if (value === undefined || value === null) return;
        if (typeof value === 'boolean') {
            out[name] = value ? '1' : '0';
        } else if (typeof value === 'object') {
            for (const [key, inner] of Object.entries(value)) {
                // PHP cuts or rewrites odd names, so "matomoUrl\0" could arrive as
                // "matomoUrl" after passing a check made on the name sent.
                if (!/^\w+$/.test(key)) throw new Error(`Invalid parameter name: ${JSON.stringify(key)}`);
                add(`${name}[${key}]`, inner);
            }
        } else {
            out[name] = String(value);
        }
    };
    for (const [name, value] of Object.entries(params)) add(name, value);
    return out;
}

export function createMatomoClient({ host, token, timeout = 30000, retryCount = 3, retryDelay = 1000, caFile }) {
    const httpsAgent = host.startsWith('https:') ? new https.Agent({ ca: trustedAuthorities(caFile) }) : undefined;
    return async function callMatomoAPI(method, params = {}) {
        const url = `${host.replace(/\/$/, '')}/index.php`;
        const requestId = `matomo-${method}-${Date.now()}`;
        // A write whose answer was lost may already be done: sending it again can
        // create a second copy. So writes get one attempt.
        const attempts = isReadMethod(method) ? retryCount : 1;

        const body = new URLSearchParams({
            ...encodeParams(params),
            module: 'API',
            method,
            format: 'JSON',
            token_auth: token
        });

        console.error(`[${requestId}] Calling Matomo API: ${method}`);

        let lastError;
        let made = 0;

        for (let attempt = 1; attempt <= attempts; attempt++) {
            made = attempt;
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), timeout);

                const response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'User-Agent': 'Matomo-MCP-Server/2.0'
                    },
                    body,
                    agent: httpsAgent,
                    signal: controller.signal
                });

                clearTimeout(timeoutId);

                if (!response.ok) {
                    const errorText = await response.text();
                    throw new Error(`HTTP ${response.status}: ${errorText.substring(0, 200)}`);
                }

                const result = await response.json();

                if (result && result.result === 'error') {
                    // The first line only: Matomo can append its stack trace.
                    const message = String(result.message || 'Unknown error').split(' #0 ')[0].replaceAll('&quot;', '"');
                    const error = new Error(`Matomo API error: ${message}`);
                    error.refusedByMatomo = true;
                    throw error;
                }

                return result;

            } catch (error) {
                lastError = error;

                if (isCertificateError(error)) {
                    lastError = new Error(`The certificate of ${new URL(host).host} is not trusted (${error.code}). If its authority is internal, set MATOMO_CA_FILE to a PEM file with it`);
                    console.error(`[${requestId}] ${lastError.message}`);
                    break;
                }

                if (error.name === 'AbortError') {
                    console.error(`[${requestId}] Timeout after ${timeout}ms (attempt ${attempt}/${attempts})`);
                } else {
                    console.error(`[${requestId}] Attempt ${attempt}/${attempts} failed: ${error.message}`);
                }

                if (error.message.includes('401') || error.message.includes('403') || error.message.includes('token_auth')) {
                    break;
                }

                if (attempt < attempts) {
                    const delay = retryDelay * Math.pow(2, attempt - 1);
                    await new Promise(resolve => setTimeout(resolve, delay));
                }
            }
        }

        const failure = new Error(`Matomo API call failed after ${made} attempt(s): ${lastError.message}`);
        // True when Matomo answered with an error; false when the outcome is unknown.
        failure.refusedByMatomo = Boolean(lastError.refusedByMatomo);
        throw failure;
    };
}
