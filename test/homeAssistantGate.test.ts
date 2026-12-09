import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { HomeAssistantGate } from '../src/gates/HomeAssistantGate';
import eventEmitter, { GATE_STATE_CHANGED } from '../src/events';
import Logger from '../src/logger';
import { silenceLogs } from './helpers';

silenceLogs();

type Reply = { data: unknown } | { error: any };
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });
const netError = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });

describe('HomeAssistantGate', () => {
    let gate: HomeAssistantGate;
    let replies: Record<string, Reply>;
    let warnings: string[];
    let events: boolean[];
    const onGate = (open: boolean) => events.push(open);

    const reply = (entity: string, r: Reply) => { replies[entity] = r; };
    const state = (s: unknown) => ({ data: { entity_id: 'x', state: s } });

    beforeEach(() => {
        gate = new HomeAssistantGate();
        gate.enabled = true;
        gate.haUrl = 'http://ha.local';
        gate.haToken = 'token';
        gate.entityIds = ['input_boolean.a', 'input_boolean.b'];

        replies = { 'input_boolean.a': state('on'), 'input_boolean.b': state('on') };
        mock.method(axios, 'get', async (url: string) => {
            const r = replies[url.split('/').pop()!];
            if ('error' in r) throw r.error;
            return { status: 200, data: r.data };
        });

        warnings = [];
        mock.method(Logger, 'warn', (...m: any[]) => { warnings.push(m.join(' ')); });

        events = [];
        eventEmitter.on(GATE_STATE_CHANGED, onGate);
    });

    afterEach(() => {
        mock.restoreAll();
        mock.timers.reset();
        eventEmitter.off(GATE_STATE_CHANGED, onGate);
    });

    it('is open when disabled or never fetched', () => {
        assert.equal(gate.isOpen(), true);
        gate.enabled = false;
        assert.equal(gate.isOpen(), true);
    });

    it('closes when any entity is off and reopens when it turns on', async () => {
        await gate.poll();
        assert.equal(gate.isOpen(), true);

        reply('input_boolean.b', state('off'));
        await gate.poll();
        assert.equal(gate.isOpen(), false);

        reply('input_boolean.b', state('on'));
        await gate.poll();
        assert.equal(gate.isOpen(), true);
        assert.deepEqual(events, [false, true], 'emits only on changes after the first poll');
    });

    for (const [name, bad] of [
        ['unavailable', state('unavailable')],
        ['unknown', state('unknown')],
        ['an HTML login page', { data: '<!DOCTYPE html><html>Sign in</html>' }],
        ['JSON without state', { data: { message: 'ok' } }],
        ['HA unreachable', { error: netError() }],
        ['HTTP 500', { error: httpError(500) }],
    ] as Array<[string, Reply]>) {
        it(`keeps the last real 'off' (without refreshing it) after ${name}`, async () => {
            reply('input_boolean.b', state('off'));
            await gate.poll();
            const fetchedAt = gate.entityFetchedAt.get('input_boolean.b');

            reply('input_boolean.b', bad);
            await gate.poll();
            assert.equal(gate.isOpen(), false);
            assert.equal(gate.entityStates.get('input_boolean.b'), 'off');
            assert.equal(gate.entityFetchedAt.get('input_boolean.b'), fetchedAt);
        });
    }

    it("reopens once the last 'off' is more than 5 minutes old", async () => {
        mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        reply('input_boolean.b', state('off'));
        await gate.poll();

        reply('input_boolean.b', state('unavailable'));
        mock.timers.tick(5 * 60 * 1000);
        await gate.poll();
        assert.equal(gate.isOpen(), false, 'exactly 5 minutes is still fresh');

        mock.timers.tick(1);
        await gate.poll();
        assert.equal(gate.isOpen(), true);
        assert.deepEqual(events, [true]);
    });

    describe('logging', () => {
        it('warns once about a rejected token, then throttles', async () => {
            reply('input_boolean.a', { error: httpError(401) });
            await gate.poll();
            await gate.poll();
            await gate.poll();
            const auth = warnings.filter(w => w.includes('rejected HA_TOKEN'));
            assert.equal(auth.length, 1);
            assert.match(auth[0], /HTTP 401.*input_boolean\.a/);
        });

        it('warns again after 10 minutes, or when the failure changes', async () => {
            mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
            reply('input_boolean.a', { error: httpError(401) });
            await gate.poll();
            mock.timers.tick(10 * 60 * 1000 + 1);
            await gate.poll();
            assert.equal(warnings.length, 2);

            reply('input_boolean.a', { error: netError() });
            await gate.poll();
            assert.equal(warnings.length, 3);
            assert.match(warnings[2], /Could not reach Home Assistant/);
        });

        it('warns (throttled) about unusable states', async () => {
            reply('input_boolean.a', state('unavailable'));
            await gate.poll();
            await gate.poll();
            assert.equal(warnings.length, 1);
            assert.match(warnings[0], /input_boolean\.a as "unavailable"/);
        });

        it('warns about a login page in front of HA', async () => {
            reply('input_boolean.a', { data: '<html><body>Login</body></html>' });
            await gate.poll();
            assert.equal(warnings.length, 1);
            assert.match(warnings[0], /HTML page for input_boolean\.a/);
        });

        it('warns about JSON without a state field', async () => {
            reply('input_boolean.a', { data: { message: 'API running.' } });
            await gate.poll();
            assert.match(warnings[0], /JSON without a "state" field/);
        });

        it('reports a repeat failure right after recovery instead of throttling it', async () => {
            reply('input_boolean.a', { error: httpError(401) });
            await gate.poll();
            reply('input_boolean.a', state('on'));
            await gate.poll();
            reply('input_boolean.a', { error: httpError(401) });
            await gate.poll();
            assert.equal(warnings.filter(w => w.includes('rejected HA_TOKEN')).length, 2);
        });

        it('throttles per entity', async () => {
            reply('input_boolean.a', { error: netError() });
            reply('input_boolean.b', { error: netError() });
            await gate.poll();
            await gate.poll();
            assert.equal(warnings.length, 2);
        });
    });
});
