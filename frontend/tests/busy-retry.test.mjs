import test from 'node:test';
import assert from 'node:assert/strict';
import {retryWhileBusy} from '../dist/busy-retry.js';

const answers = statuses => {
    const calls = {count: 0};
    return [() => Promise.resolve(new Response('', {status: statuses[Math.min(calls.count++, statuses.length - 1)]})), calls];
};
const immediately = () => Promise.resolve();

test('a busy server is asked again, any other answer is returned at once', async () => {
    let [request, calls] = answers([503, 429, 200]);
    assert.equal((await retryWhileBusy(request, undefined, immediately)).status, 200); assert.equal(calls.count, 3);
    for (const status of [200, 404, 422]) {
        [request, calls] = answers([status]);
        assert.equal((await retryWhileBusy(request, undefined, immediately)).status, status); assert.equal(calls.count, 1);
    }
});

test('retries are bounded and stop when aborted', async () => {
    let [request, calls] = answers([503]);
    assert.equal((await retryWhileBusy(request, undefined, immediately)).status, 503); assert.equal(calls.count, 5);
    const controller = new AbortController();
    [request, calls] = answers([503]);
    await assert.rejects(retryWhileBusy(request, controller.signal, async () => controller.abort()), {name: 'AbortError'});
    assert.equal(calls.count, 1);
});
