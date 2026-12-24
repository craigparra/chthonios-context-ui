import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.location ??= { hostname: 'localhost', port: '' };
const { canaryNotice } = await import('../site/js/config/config.js');

test('only a canary says that it forgets', () => {
    for (const host of ['chth-canary.chthonios.org', 'chth-ctx-canary.chthonios.org']) {
        assert.equal(canaryNotice(host),
            'This is a canary. It sleeps when nobody uses it, and then loses everything written to it.');
    }
    for (const host of ['localhost', 'chth-dev.chthonios.org', 'canary.example.org', 'example.org']) {
        assert.equal(canaryNotice(host), null);
    }
});
