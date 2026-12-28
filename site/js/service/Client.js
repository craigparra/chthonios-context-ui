import { parse, stringify } from '../flow/json.js';

const CONTEXT_VERSION = 'context.chthonios.org/v1';
const CORE_VERSION = 'iac.chthonios.org/v1';
const FLOW_VERSION = 'flow.chthonios.org/v1';
const SLOW_MS = 3000;
// What may be posted, by mode.
const POSTS = {
    similar: [/^namespaces\/[^/]+\/Statement\/[^/]+\/similar$/, CONTEXT_VERSION, 'the context Statement similar operation'],
    flow: [/^namespaces\/[^/]+\/Flow\/[^/]+\/(outline|trace)$/, FLOW_VERSION, 'the Flow outline or trace operation'],
    call: [/^namespaces\/[^/]+\/Producer\/[^/]+\/(request|send)$/, CORE_VERSION, 'the Producer request or send operation'],
};

function httpError(status, message) {
    return Object.assign(new Error(message), { status });
}

function endpoint(base) {
    const url = new URL(base, globalThis.location?.href);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        throw new TypeError('Use an HTTP endpoint URL without credentials, a query or a fragment.');
    }
    url.pathname = url.pathname.replace(/\/*$/, '/');
    return url;
}

function requestURL(base, path, params) {
    // API paths starting with / are rooted at the IAC mount, including on static hosts.
    if (typeof path !== 'string' || /^(?:\/\/|[a-z][\w+.\-]*:)|[\\\s#\u0000-\u001f]/i.test(path)) {
        throw new TypeError('Expected an API path within the configured endpoint.');
    }
    const rawPath = path.split('?')[0];
    const decoded = decodeURIComponent(rawPath);
    if (decoded.includes('\\') || decoded.split('/').some(segment => segment === '..' || segment === '.')) {
        throw new TypeError('Path leaves the configured endpoint.');
    }

    const url = new URL(path.replace(/^\//, ''), base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
        throw new TypeError('Path leaves the configured endpoint.');
    }
    const entries = params instanceof URLSearchParams ? params : Object.entries(params ?? {});
    for (const [key, value] of entries) {
        for (const item of Array.isArray(value) ? value : [value]) {
            if (item != null) url.searchParams.append(key, item);
        }
    }
    return url;
}

// The reader writes nothing to the graph. It posts only to these verbs, and to a Producer's only when a person asks for it.
function postOnly(base, url, pattern, version, operation) {
    const relative = url.pathname.slice(base.pathname.length);
    if (!pattern.test(relative) || /%2f/i.test(relative) || url.searchParams.getAll('apiVersion').some(v => v !== version)) {
        throw new TypeError('Expected ' + operation + '.');
    }
    url.searchParams.set('apiVersion', version);
}

// Why the endpoint refused a request, when it says so.
async function reason(response) {
    try {
        const { error } = await response.json();
        return typeof error === 'string' && error ? error : null;
    } catch {
        return null;
    }
}

function basicRealm(header) {
    // Split challenges and parameters on commas outside quoted strings.
    const fields = header?.match(/(?:[^",]|"(?:\\.|[^"\\])*")+/g) ?? [];
    let basic = false;
    for (const field of fields) {
        let part = field.trim();
        const scheme = /^([\w-]+)(?:\s+|$)(?!\s*=)/.exec(part);
        if (scheme) {
            if (basic) break;
            basic = scheme[1].toLowerCase() === 'basic';
            part = part.slice(scheme[0].length);
        }
        if (basic) {
            const realm = /^realm\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^\s,]+))/i.exec(part);
            if (realm) return (realm[1] ?? realm[2]).replace(/\\(.)/g, '$1');
        }
    }
    return basic ? '' : null;
}

function basicCredential(input) {
    if (!input) throw httpError(401, 'Sign-in cancelled.');
    const { username, password } = input;
    if (typeof username !== 'string' || typeof password !== 'string' || username.includes(':')) {
        throw httpError(401, 'Basic sign-in requires a username without a colon and a password.');
    }
    const bytes = new TextEncoder().encode(username + ':' + password);
    const header = 'Basic ' + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
    return { header };
}

function maySendCredentials(url) {
    return url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '[::1]' ||
        /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
}

function waitFor(promise, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
}

export class Auth {
    onChallenge = null;
    onChange = null;
    controller = new AbortController();
    credential = null;
    pending = null;
    rejected = false;
    cancellations = 0;

    get authenticated() {
        return this.credential !== null;
    }

    setCredential(credential) {
        const previous = this.authenticated;
        this.credential = credential;
        if (previous !== this.authenticated) this.onChange?.(this.authenticated);
    }

    clear() {
        this.controller.abort();
        this.pending?.controller.abort();
        this.controller = new AbortController();
        this.pending = null;
        this.setCredential(null);
        this.rejected = false;
        this.cancellations = 0;
    }

    reject(credential) {
        if (credential && credential === this.credential) {
            this.setCredential(null);
            this.rejected = true;
        }
    }

    async challenge(realm, signal, cancellations) {
        if (cancellations !== this.cancellations) throw httpError(401, 'Sign-in cancelled.');
        if (this.credential) return this.credential;
        if (!this.onChallenge) throw httpError(401, 'Basic sign-in required.');
        if (!this.pending) {
            const controller = new AbortController();
            const prompt = { controller, waiters: 0 };
            this.pending = prompt;
            prompt.result = Promise.resolve().then(() => {
                controller.signal.throwIfAborted();
                return this.onChallenge({ realm, rejected: this.rejected, signal: controller.signal });
            }).then(input => {
                controller.signal.throwIfAborted();
                return basicCredential(input);
            }).catch(error => {
                controller.signal.throwIfAborted();
                this.cancellations++;
                throw error?.status ? error : httpError(401, error?.message || 'Sign-in cancelled.');
            });
        }
        const prompt = this.pending;
        prompt.waiters++;
        try {
            const credential = await waitFor(prompt.result, signal);
            signal.throwIfAborted();
            this.setCredential(credential);
            this.rejected = false;
            return credential;
        } finally {
            if (--prompt.waiters === 0 && this.pending === prompt) {
                this.pending = null;
                prompt.controller.abort();
            }
        }
    }
}

export class Client {
    // Called with true when a first read becomes slow, and with false when none is.
    onWaiting = null;
    slow = 0;

    async answer(url, options, patient) {
        // A call takes as long as the service behind it, which says nothing about the server.
        if (patient) return fetch(url, options);
        let waiting = false;
        const timer = setTimeout(() => {
            waiting = true;
            if (++this.slow === 1) this.onWaiting?.(true);
        }, SLOW_MS);
        try {
            return await fetch(url, options);
        } finally {
            clearTimeout(timer);
            if (waiting && --this.slow === 0) this.onWaiting?.(false);
        }
    }

    configure(base, auth) {
        const url = endpoint(base);
        this.auth?.clear();
        if (auth !== this.auth) auth.clear();
        this.auth = auth;
        this.base = url.href;
    }

    get(path, params, signal) {
        return this.read(path, params, signal, 'json');
    }

    bytes(path, signal) {
        return this.read(path, null, signal, 'bytes');
    }

    similar(path, params, signal) {
        return this.read(path, params, signal, 'similar');
    }

    // The Flow verbs outline and trace. Neither changes anything.
    flow(path, body, signal) {
        return this.read(path, null, signal, 'flow', stringify(body));
    }

    // The Producer verbs request and send, which reach whatever the Producer reaches. The reply is text.
    call(path, body, signal) {
        return this.read(path, null, signal, 'call', stringify(body));
    }

    async text(response, signal) {
        try {
            const text = await response.text();
            signal.throwIfAborted();
            return text;
        } catch (error) {
            signal.throwIfAborted();
            throw httpError(0, 'The reply was cut off. ' + error.message);
        }
    }

    async read(path, params, callerSignal, mode, body = '{}') {
        const base = new URL(this.base);
        const url = requestURL(base, path, params);
        const auth = this.auth;
        const cancellations = auth.cancellations;
        const session = auth.controller.signal;
        const signal = callerSignal ? AbortSignal.any([session, callerSignal]) : session;
        const headers = new Headers({ Accept: mode === 'bytes' ? '*/*' : 'application/json' });
        const options = { method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', headers, signal };
        if (POSTS[mode]) {
            postOnly(base, url, ...POSTS[mode]);
            options.method = 'POST';
            options.body = body;
            headers.set('Content-Type', 'application/json');
        }

        let credential = auth.credential;
        while (true) {
            signal.throwIfAborted();
            if (credential) headers.set('Authorization', credential.header);
            let response;
            try {
                response = await this.answer(url, options, mode === 'call');
            } catch (error) {
                signal.throwIfAborted();
                throw httpError(0, 'Could not reach the configured endpoint. ' + error.message);
            }
            signal.throwIfAborted();
            const refused = (mode === 'flow' && response.status === 400) || (mode === 'call' && [400, 500].includes(response.status)) ?
                await reason(response) : null;
            signal.throwIfAborted();
            if (refused) throw httpError(response.status, refused);
            if (!response.ok) response.body?.cancel().catch(() => {});
            if (response.status === 401) {
                auth.reject(credential);
                const realm = basicRealm(response.headers.get('WWW-Authenticate'));
                if (realm === null) throw httpError(401, 'The endpoint did not advertise supported Basic authentication.');
                if (!maySendCredentials(url)) throw httpError(401, 'Basic sign-in requires HTTPS or a loopback endpoint.');
                credential = await auth.challenge(realm, signal, cancellations);
                continue;
            }
            if (!response.ok) {
                throw httpError(response.status, response.status === 403 ? 'Access denied (403).' :
                    'The endpoint returned HTTP ' + response.status + '.');
            }
            if (mode === 'bytes') return response;
            if (mode === 'call') return this.text(response, signal);
            try {
                const data = mode === 'flow' ? parse(await response.text()) : await response.json();
                signal.throwIfAborted();
                return data;
            } catch {
                signal.throwIfAborted();
                throw httpError(response.status, 'The endpoint returned invalid JSON.');
            }
        }
    }
}
