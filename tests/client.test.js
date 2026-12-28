import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Auth, Client } from '../site/js/service/Client.js';

const base = 'https://iac.example.test/platform/iac';
const challenge = (header = 'Basic realm="IAC"') =>
    new Response(null, { status: 401, headers: { 'WWW-Authenticate': header } });
const json = (data = { ok: true }) => Response.json(data);
const credentials = { username: 'ontologist', password: 'sécure' };
const authorization = 'Basic ' + Buffer.from('ontologist:sécure').toString('base64');

function fixture(t, responder, endpoint = base) {
    const auth = new Auth();
    const client = new Client();
    client.configure(endpoint, auth);
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const request = new Request(url, options);
        requests.push(request);
        return responder(request);
    });
    return { auth, client, requests };
}

test('anonymous JSON and retained bytes use the full mount and repeat query values', async t => {
    const { client, requests, auth } = fixture(t, request =>
        request.headers.get('Accept') === '*/*' ? new Response('Résumé') : json());
    assert.deepEqual(await client.get('/kinds/Statement', { w: ['s = foo', 'o = bar'], limit: 0, skip: null }), { ok: true });
    const bytes = await client.bytes('documents/ns/source.md');
    assert.ok(bytes instanceof Response);
    assert.equal(await bytes.text(), 'Résumé');
    assert.equal(requests[0].url, base + '/kinds/Statement?w=s+%3D+foo&w=o+%3D+bar&limit=0');
    assert.equal(requests[1].url, base + '/documents/ns/source.md');
    for (const request of requests) {
        assert.equal(request.method, 'GET');
        assert.equal(request.headers.get('Authorization'), null);
        assert.equal(request.credentials, 'omit');
        assert.equal(request.cache, 'no-store');
    }
    assert.equal(auth.authenticated, false);
});

test('parallel anonymous challenges and a late 401 use one prompt and retry each read', async t => {
    const late = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    const answer = Promise.withResolvers();
    const { client, auth } = fixture(t, request => {
        if (request.headers.get('Authorization') === authorization) return json(request.url);
        if (request.url.endsWith('/delayed')) return late.promise;
        return challenge('Bearer realm="external, issuer", Basic charset="UTF-8", realm="IAC, files"');
    });
    let prompts = 0;
    auth.onChallenge = ({ realm, rejected }) => {
        assert.equal(realm, 'IAC, files');
        assert.equal(rejected, false);
        prompts++;
        waiting.resolve();
        return answer.promise;
    };
    const reads = ['one', 'two', 'delayed'].map(path => client.get(path));
    await waiting.promise;
    answer.resolve(credentials);
    assert.equal(await reads[0], base + '/one');
    late.resolve(challenge());
    assert.deepEqual(await Promise.all(reads), ['one', 'two', 'delayed'].map(path => base + '/' + path));
    assert.equal(prompts, 1);
    assert.equal(auth.authenticated, true);
    assert.equal(await client.get('next'), base + '/next');
});

test('a rejected credential is replaced and logout returns to anonymous reads', async t => {
    const { auth, client, requests } = fixture(t, request =>
        request.headers.get('Authorization') === authorization ? json() : challenge());
    const attempts = [];
    const changes = [];
    auth.onChange = value => changes.push(value);
    auth.onChallenge = ({ rejected }) => {
        attempts.push(rejected);
        return rejected ? credentials : { username: 'wrong', password: 'bad' };
    };
    await client.get('/private');
    assert.deepEqual(attempts, [false, true]);
    assert.equal(auth.authenticated, true);
    auth.clear();
    assert.deepEqual(changes, [true, false, true, false]);
    assert.equal(auth.authenticated, false);
    auth.onChallenge = () => null;
    await assert.rejects(client.bytes('/private'), { status: 401, message: /cancelled/i });
    assert.equal(requests.at(-1).headers.get('Authorization'), null);
});

test('a cancelled prompt is shared across the outstanding reads and a new read can sign in', async t => {
    const late = Promise.withResolvers();
    const { auth, client } = fixture(t, request => {
        if (request.headers.has('Authorization')) return json();
        return request.url.endsWith('/late') ? late.promise : challenge();
    });
    let prompts = 0;
    auth.onChallenge = () => {
        prompts++;
        return null;
    };
    const delayed = client.get('late');
    await assert.rejects(client.get('first'), { status: 401 });
    late.resolve(challenge());
    await assert.rejects(delayed, { status: 401 });
    assert.equal(prompts, 1);
    assert.equal(auth.authenticated, false);
    auth.onChallenge = () => credentials;
    await client.get('next');
    assert.equal(auth.authenticated, true);
});

test('an aborted reader leaves a shared sign-in active for the other readers', async t => {
    const waiting = Promise.withResolvers();
    const answer = Promise.withResolvers();
    const { auth, client } = fixture(t, request =>
        request.headers.has('Authorization') ? json() : challenge());
    auth.onChallenge = ({ signal }) => {
        waiting.resolve(signal);
        return answer.promise;
    };
    const abort = new AbortController();
    const first = client.get('/first', null, abort.signal);
    const second = client.get('/second');
    const signal = await waiting.promise;
    abort.abort();
    await assert.rejects(first, { name: 'AbortError' });
    assert.equal(signal.aborted, false);
    answer.resolve(credentials);
    assert.deepEqual(await second, { ok: true });
});

test('a profile switch cancels a pending prompt and late reads using the old session', async t => {
    const waiting = Promise.withResolvers();
    const answer = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const { auth, client, requests } = fixture(t, request =>
        request.url.endsWith('/pending') ? pending.promise : challenge());
    auth.onChallenge = ({ signal }) => {
        waiting.resolve(signal);
        return answer.promise;
    };
    const read = client.get('/private');
    const other = client.get('/pending');
    const promptSignal = await waiting.promise;
    client.configure('https://other.test/iac', auth);
    assert.ok(promptSignal.aborted);
    await assert.rejects(read, { name: 'AbortError' });
    pending.resolve(json('old data'));
    await assert.rejects(other, { name: 'AbortError' });
    answer.resolve(credentials);
    auth.onChallenge = () => null;
    await assert.rejects(client.get('/new'), { status: 401 });
    assert.equal(auth.authenticated, false);
    assert.equal(requests.at(-1).url, 'https://other.test/iac/new');
    assert.equal(requests.at(-1).headers.get('Authorization'), null);
});

test('403, missing Basic and non-loopback plaintext challenges preserve status without prompting', async t => {
    const { auth, client } = fixture(t, request => {
        if (request.url.endsWith('/denied')) return new Response(null, { status: 403 });
        if (request.url.endsWith('/unsupported')) return challenge('Bearer realm="example, Basic realm=bogus"');
        return challenge();
    });
    auth.onChallenge = () => assert.fail('Unexpected prompt');
    await assert.rejects(client.get('/denied'), { status: 403 });
    await assert.rejects(client.get('/unsupported'), { status: 401, message: /supported Basic/ });
    client.configure('http://api.example.test/iac', auth);
    await assert.rejects(client.get('/private'), { status: 401, message: /HTTPS/ });
});

test('rejects credential-bearing endpoint URLs, paths outside the mount and other POST verbs before fetch', async t => {
    const { client, auth, requests } = fixture(t, () => json());
    for (const endpoint of ['https://user:pass@host/iac', 'file:///tmp/site', base + '?auth=x']) {
        assert.throws(() => client.configure(endpoint, auth), TypeError);
    }
    for (const path of ['//other.test/iac', 'https://other.test/iac', '../outside', '/%2e%2e/out', '/a%2f..%2fout', '/\\other.test/foo']) {
        await assert.rejects(client.get(path), TypeError);
    }
    for (const path of ['/apply', '/namespaces/n/Statement/s/rescore', '/namespaces/n/Document/s/similar']) {
        await assert.rejects(client.similar(path), TypeError);
    }
    await assert.rejects(client.similar('/namespaces/n/Statement/s/similar', { apiVersion: 'elsewhere/v1' }), TypeError);
    assert.equal(requests.length, 0);
    await client.similar('/namespaces/n/Statement/s/similar');
    assert.equal(requests[0].method, 'POST');
    assert.equal(await requests[0].text(), '{}');
    assert.equal(new URL(requests[0].url).searchParams.get('apiVersion'), 'context.chthonios.org/v1');
});

test('loopback development permits sign-in and authenticated redirects never reach a sibling mount', async t => {
    let escaped = false;
    const server = createServer((request, response) => {
        if (request.url === '/outside') escaped = true;
        if (!request.headers.authorization) response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="dev"' });
        else if (request.url === '/iac/redirect') response.writeHead(302, { Location: '/outside' });
        else response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const auth = new Auth();
    const client = new Client();
    client.configure('http://127.0.0.1:' + server.address().port + '/iac', auth);
    auth.onChallenge = () => credentials;
    await client.get('/private');
    assert.ok(auth.authenticated);
    await assert.rejects(client.get('/redirect'), { status: 0 });
    assert.equal(escaped, false);
});

test('a slow read says it is waiting once, however many reads wait', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const answers = [];
    const { client } = fixture(t, () => {
        const answer = Promise.withResolvers();
        answers.push(answer);
        return answer.promise;
    });
    const said = [];
    client.onWaiting = waiting => said.push(waiting);
    const first = client.get('/one'), second = client.get('/two');
    t.mock.timers.tick(2999);
    assert.deepEqual(said, []);
    t.mock.timers.tick(1);
    assert.deepEqual(said, [true]);
    answers[0].resolve(json());
    await first;
    assert.deepEqual(said, [true]);
    answers[1].resolve(json());
    await second;
    assert.deepEqual(said, [true, false]);
});

test('a quick, failed or cancelled read leaves no waiting message behind', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let answer;
    const { client } = fixture(t, request => {
        answer = Promise.withResolvers();
        request.signal.addEventListener('abort', () => answer.reject(request.signal.reason));
        return answer.promise;
    });
    const said = [];
    client.onWaiting = waiting => said.push(waiting);
    let read = client.get('/quick');
    answer.resolve(json());
    await read;
    t.mock.timers.tick(5000);
    assert.deepEqual(said, []);

    read = client.get('/fails');
    t.mock.timers.tick(3000);
    answer.reject(new TypeError('offline'));
    await assert.rejects(read, { status: 0 });
    assert.deepEqual(said, [true, false]);

    const controller = new AbortController();
    read = client.get('/cancelled', null, controller.signal);
    t.mock.timers.tick(3000);
    controller.abort();
    await assert.rejects(read);
    assert.deepEqual(said, [true, false, true, false]);
});

test('the client posts only outline and trace to a Flow', async t => {
    const { client, requests } = fixture(t, () => new Response('{"in":{"n":12345678901234567890}}'));
    for (const path of ['/namespaces/n/Flow/f/run', '/namespaces/n/Flow/f/emit', '/namespaces/n/Statement/s/trace',
        '/namespaces/n/Flow/f%2Fg/trace', '/namespaces/n/Flow/f', '/apply']) {
        await assert.rejects(client.flow(path, {}), TypeError);
    }
    await assert.rejects(client.flow('/namespaces/n/Flow/f/trace?apiVersion=elsewhere/v1', {}), TypeError);
    assert.equal(requests.length, 0);
    const reply = await client.flow('/namespaces/n/Flow/f/trace', { input: 1 });
    assert.equal(requests[0].method, 'POST');
    assert.equal(new URL(requests[0].url).search, '?apiVersion=flow.chthonios.org%2Fv1');
    assert.equal(await requests[0].text(), '{"input":1}');
    await client.flow('/namespaces/n/Flow/f/trace', reply);
    assert.equal(await requests[1].text(), '{"in":{"n":12345678901234567890}}');
});

test('a refused flow request gives its reason, and a failed one only its status', async t => {
    let status = 400;
    const { client } = fixture(t, () => Response.json({ error: 'the input: expected an object, got 3' }, { status }));
    await assert.rejects(client.flow('/namespaces/n/Flow/f/trace', {}),
        { status: 400, message: 'the input: expected an object, got 3' });
    await assert.rejects(client.get('/kinds/Flow'), { status: 400, message: 'The endpoint returned HTTP 400.' });
    status = 500;
    await assert.rejects(client.flow('/namespaces/n/Flow/f/trace', {}),
        { status: 500, message: 'The endpoint returned HTTP 500.' });
});

test('the client posts only request and send to a Producer, and gives the reply as text', async t => {
    let answer = () => new Response('{"n":12345678901234567890}');
    const { client, requests } = fixture(t, () => answer());
    for (const path of ['/namespaces/n/Producer/p/asyncSend', '/namespaces/n/Producer/p/delete', '/namespaces/n/Route/r/request',
        '/namespaces/n/Producer/a%2Fb/send', '/namespaces/n/Producer/p', '/namespaces/n/Producer/p/request/x']) {
        await assert.rejects(client.call(path, {}), TypeError);
    }
    await assert.rejects(client.call('/namespaces/n/Producer/p/send?apiVersion=elsewhere/v1', {}), TypeError);
    await assert.rejects(client.flow('/namespaces/n/Producer/p/send', {}), TypeError);
    assert.equal(requests.length, 0);
    assert.equal(await client.call('/namespaces/n/Producer/p/request', { headers: { a: 'b' }, body: 1 }), '{"n":12345678901234567890}');
    assert.equal(requests[0].method, 'POST');
    assert.equal(new URL(requests[0].url).search, '?apiVersion=iac.chthonios.org%2Fv1');
    assert.equal(await requests[0].text(), '{"headers":{"a":"b"},"body":1}');
    answer = () => new Response('not JSON');
    assert.equal(await client.call('/namespaces/n/Producer/p/send', {}), 'not JSON');
    answer = () => Response.json({ error: 'the service answered 503' }, { status: 500 });
    await assert.rejects(client.call('/namespaces/n/Producer/p/request', {}), { status: 500, message: 'the service answered 503' });
    answer = () => new Response('<html>', { status: 504 });
    await assert.rejects(client.call('/namespaces/n/Producer/p/request', {}), { status: 504, message: 'The endpoint returned HTTP 504.' });
});

test('a slow call is not taken for a server that wakes', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const answer = Promise.withResolvers(), { client } = fixture(t, () => answer.promise), said = [];
    client.onWaiting = waiting => said.push(waiting);
    const read = client.call('/namespaces/n/Producer/p/request', {});
    t.mock.timers.tick(9000);
    answer.resolve(new Response('1'));
    await read;
    assert.deepEqual(said, []);
});

test('a flow request is sent again with its body after sign-in', async t => {
    const bodies = [];
    const { client, auth } = fixture(t, async request => {
        bodies.push(await request.clone().text());
        return request.headers.get('Authorization') === authorization ? json() : challenge();
    });
    auth.onChallenge = async () => credentials;
    await client.flow('/namespaces/n/Flow/f/trace', { input: 'x' });
    assert.deepEqual(bodies, ['{"input":"x"}', '{"input":"x"}']);
});
