// HTTP client for the Matomo API, plus the rule of what counts as a read.

import fetch from 'node-fetch';
import https from 'node:https';

// Allow self-signed certificates (common for internal servers)
const httpsAgent = new https.Agent({ rejectUnauthorized: false });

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

export function createMatomoClient({ host, token, timeout = 30000, retryCount = 3, retryDelay = 1000 }) {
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
                    agent: url.startsWith('https:') ? httpsAgent : undefined,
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
