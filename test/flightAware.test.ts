import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import storage from 'node-persist';
import { FlightAware } from '../src/services/FlightAware';
import { silenceLogs, useTempStorage } from './helpers';

silenceLogs();

// Minimal FlightAware page carrying the bootstrap blob the service scrapes
const page = (origin: string, destination: string, extra: Record<string, any> = {}) =>
    `<html><script>var trackpollBootstrap = ${JSON.stringify({
        flights: {
            'UAL1-123': {
                origin: { iata: origin, friendlyLocation: `${origin} city` },
                destination: { iata: destination, friendlyLocation: `${destination} city` },
                relatedThumbnails: [{ thumbnail: 'https://img/plane.jpg' }],
                track: new Array(50).fill({ lat: 1, lon: 2 }), // bulky data the cache must not keep
                ...extra,
            },
        },
    })};</script></html>`;

type FetchReply = { status: number, body?: string } | { error: Error };

describe('FlightAware', () => {
    let cleanup: () => Promise<void>;
    let replies: FetchReply[];
    let fetched: string[];
    let cancelled: number;
    let fa: FlightAware;

    const respond = (...r: FetchReply[]) => { replies.push(...r); };

    beforeEach(async () => {
        cleanup = await useTempStorage();
        mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
        replies = [];
        fetched = [];
        cancelled = 0;
        mock.method(globalThis, 'fetch', async (url: string) => {
            fetched.push(String(url));
            const r = replies.shift();
            if (!r) throw new Error('unexpected fetch ' + url);
            if ('error' in r) throw r.error;
            return {
                status: r.status,
                ok: r.status >= 200 && r.status < 300,
                text: async () => r.body ?? '',
                body: { cancel: async () => { cancelled++; } },
            };
        });
        fa = new FlightAware();
    });

    afterEach(async () => {
        mock.restoreAll();
        mock.timers.reset();
        await cleanup();
    });

    it('scrapes origin, destination and image', async () => {
        respond({ status: 200, body: page('ORD', 'SFO') });
        const r = await fa.check('UAL1', 'abc');
        assert.deepEqual(r.from, { code: 'ORD', location: 'ORD city' });
        assert.deepEqual(r.to, { code: 'SFO', location: 'SFO city' });
        assert.equal(r.planeImage, 'https://img/plane.jpg');
        assert.equal(r.useCache, false);
        assert.equal(r.blocked, false);
        assert.deepEqual(fetched, ['https://www.flightaware.com/live/flight/UAL1']);
    });

    it('serves repeats from memory without fetching', async () => {
        respond({ status: 200, body: page('ORD', 'SFO') });
        await fa.check('UAL1', 'abc');
        const r = await fa.check('UAL1', 'abc');
        assert.equal(r.useCache, true);
        assert.equal(r.from.code, 'ORD');
        assert.equal(fetched.length, 1);
    });

    it('persists a slim entry that a restarted instance reads from disk', async () => {
        respond({ status: 200, body: page('ORD', 'SFO') });
        await fa.check('UAL1', 'abc');

        const stored = await storage.getItem('flight_aware:UAL1');
        assert.equal(stored.flights['UAL1-123'].track, undefined, 'bulky fields dropped');

        const restarted = new FlightAware();
        const r = await restarted.check('UAL1', 'abc');
        assert.equal(r.useCache, true);
        assert.equal(r.to.code, 'SFO');
        assert.equal(fetched.length, 1);
    });

    it('refetches after the 12 hour cache window', async () => {
        respond({ status: 200, body: page('ORD', 'SFO') }, { status: 200, body: page('ORD', 'DEN') });
        await fa.check('UAL1', 'abc');
        mock.timers.tick(12 * 60 * 60 * 1000 + 1000);
        const r = await fa.check('UAL1', 'abc');
        assert.equal(r.to.code, 'DEN');
        assert.equal(fetched.length, 2);
    });

    it('caps the memory cache, including entries loaded from disk', async () => {
        const max = (FlightAware as any).MAX_MEMORY_ENTRIES as number;
        const memory = (fa as any).memory as Map<string, unknown>;
        const entry = { created_at_timestamp: Math.floor(Date.now() / 1000), flights: { x: {} } };
        for (let i = 0; i < max; i++) memory.set(`CS${i}`, entry);

        await storage.setItem('flight_aware:DISK1', entry);
        await fa.check('DISK1', 'abc');
        assert.equal(memory.size, max);
        assert.ok(memory.has('DISK1'));
        assert.ok(!memory.has('CS0'), 'oldest evicted');

        respond({ status: 200, body: page('ORD', 'SFO') });
        await fa.check('LIVE1', 'abc');
        assert.equal(memory.size, max);
        assert.ok(!memory.has('CS1'));
    });

    it('reports blocked flights', async () => {
        respond({ status: 200, body: page('ORD', 'SFO', { blocked: true }) });
        const r = await fa.check('UAL1', 'abc');
        assert.equal(r.blocked, true);
    });

    describe('failures', () => {
        it('remembers a 404 for 10 minutes without backing off other callsigns', async () => {
            respond({ status: 404 }, { status: 200, body: page('ORD', 'SFO') });
            const r = await fa.check('GONE1', 'abc');
            assert.match(r.error, /HTTP 404/);
            assert.equal(cancelled, 1, 'error body is released');

            assert.match((await fa.check('GONE1', 'abc')).error, /HTTP 404/);
            assert.equal(fetched.length, 1, 'negative cache hit');

            assert.equal((await fa.check('UAL1', 'abc')).from.code, 'ORD', 'no backoff');

            mock.timers.tick(10 * 60 * 1000 + 1);
            respond({ status: 404 });
            await fa.check('GONE1', 'abc');
            assert.equal(fetched.length, 3);
        });

        it('treats a page without the bootstrap data as a per-callsign failure', async () => {
            respond({ status: 200, body: '<html>Are you a robot?</html>' }, { status: 200, body: page('ORD', 'SFO') });
            assert.match((await fa.check('UAL1', 'abc')).error, /No variable match/);
            assert.equal((await fa.check('DAL2', 'abc')).from.code, 'ORD');
        });

        for (const [name, reply] of [
            ['HTTP 429', { status: 429 }],
            ['HTTP 403', { status: 403 }],
            ['HTTP 503', { status: 503 }],
            ['a network error', { error: new Error('fetch failed') }],
        ] as Array<[string, FetchReply]>) {
            it(`backs off all live lookups after ${name}`, async () => {
                respond(reply);
                await fa.check('UAL1', 'abc');
                const r = await fa.check('DAL2', 'abc');
                assert.match(r.error, /backing off/);
                assert.equal(fetched.length, 1);
            });
        }

        it('doubles the backoff up to 5 minutes and clears it on success', async () => {
            const waits: number[] = [];
            for (let i = 0; i < 6; i++) {
                respond({ status: 503 });
                await fa.check(`F${i}`, 'abc');
                waits.push((fa as any).backoffMs);
                mock.timers.tick((fa as any).backoffMs);
            }
            assert.deepEqual(waits, [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);

            respond({ status: 200, body: page('ORD', 'SFO') });
            await fa.check('UAL1', 'abc');
            assert.equal((fa as any).backoffMs, 0);
        });

        it('still serves cached routes while backing off', async () => {
            respond({ status: 200, body: page('ORD', 'SFO') });
            await fa.check('UAL1', 'abc');
            respond({ status: 503 });
            await fa.check('DAL2', 'abc');

            const restarted = new FlightAware();
            (restarted as any).backoffUntil = Date.now() + 60_000;
            const r = await restarted.check('UAL1', 'abc');
            assert.equal(r.from.code, 'ORD');
            assert.equal(r.useCache, true);
        });
    });
});
