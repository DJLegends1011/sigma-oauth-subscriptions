import test from 'node:test';
import assert from 'node:assert/strict';
import { chatCodexCli, termuxCodexLaunch, waitForCodex, withRoutingRetry } from '../server/codex-cli.js';

test('plain Termux maps DNS and CA files before launching the Node shim', () => {
    const prefix = '/data/data/com.termux/files/usr';
    const bin = { path: prefix + '/bin/codex', command: prefix + '/bin/node', args: ['codex.js'] };
    const launch = termuxCodexLaunch(bin, prefix, path => path.startsWith(prefix) ? { dev: 1, ino: 2 } : undefined);
    assert.equal(launch.command, prefix + '/bin/proot');
    assert.deepEqual(launch.args, [
        '-b', prefix + '/etc/resolv.conf:/etc/resolv.conf',
        '-b', prefix + '/etc/tls/cert.pem:/etc/ssl/certs/ca-certificates.crt',
        bin.command, 'codex.js',
    ]);
    assert.equal(termuxCodexLaunch(bin, prefix, () => ({ dev: 1, ino: 2 })), bin);
    assert.equal(termuxCodexLaunch(bin, prefix, () => { throw new Error('missing'); }), bin);
    assert.equal(termuxCodexLaunch(bin, '/usr'), bin);
});

const routing = new Error('workspace routing discovery failed');

test('Codex recovers once before streaming any output', async () => {
    let calls = 0;
    const result = withRoutingRetry(async function* () {
        if (++calls === 1) throw routing;
        yield { text: 'OK' };
    });
    assert.deepEqual(await Array.fromAsync(result), [{ text: 'OK' }]);
    assert.equal(calls, 2);
});

test('Codex stops after a second discovery failure', async () => {
    let calls = 0;
    const result = withRoutingRetry(async function* () {
        calls++;
        throw routing;
    });
    await assert.rejects(Array.fromAsync(result), routing);
    assert.equal(calls, 2);
});

test('Codex never replays partial output or retries unrelated failures', async () => {
    for (const partial of [true, false]) {
        const error = partial ? routing : new Error('quota');
        let calls = 0;
        const result = withRoutingRetry(async function* () {
            calls++;
            if (partial) yield { text: 'Hello' };
            throw error;
        });
        await assert.rejects(Array.fromAsync(result), error);
        assert.equal(calls, 1);
    }
});

test('a deadline stops one caller while shared startup can finish', async () => {
    const controller = new AbortController();
    const timeout = new Error('timeout');
    let finish;
    const startup = new Promise(resolve => { finish = resolve; });
    const pending = waitForCodex(startup, controller.signal);
    controller.abort(timeout);
    await assert.rejects(pending, err => err === timeout);
    finish('ready');
    assert.equal(await startup, 'ready');
    await assert.rejects(chatCodexCli({}, {}, {}, controller.signal, Error), err => err === timeout);
});

test('aborted streams cannot report an empty success', async () => {
    const controller = new AbortController();
    const result = withRoutingRetry(async function* () {
        controller.abort(new Error('deadline'));
    }, controller.signal);
    await assert.rejects(Array.fromAsync(result), /deadline/);
});
