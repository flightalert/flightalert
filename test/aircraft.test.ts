import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Aircraft } from '../src/models/aircraft';

// env.d.ts types these as numbers, but at runtime process.env only holds strings
const env = process.env as Record<string, string | undefined>;

describe('Aircraft range checks', () => {
    const saved = { d: env.NOTIFY_DISTANCE, a: env.NOTIFY_ALTITUDE };
    before(() => {
        env.NOTIFY_DISTANCE = '0.5';
        env.NOTIFY_ALTITUDE = '3000';
    });
    after(() => {
        for (const [k, v] of [['NOTIFY_DISTANCE', saved.d], ['NOTIFY_ALTITUDE', saved.a]] as const) {
            if (v === undefined) delete env[k]; else env[k] = v;
        }
    });

    describe('isTooHigh', () => {
        it('accepts numeric altitudes at or below the limit', () => {
            assert.equal(Aircraft.isTooHigh(0), false);
            assert.equal(Aircraft.isTooHigh(2999), false);
            assert.equal(Aircraft.isTooHigh(3000), false);
            assert.equal(Aircraft.isTooHigh('1500'), false, 'numeric string');
            assert.equal(Aircraft.isTooHigh(-50), false, 'below sea level');
        });

        it('rejects altitudes above the limit', () => {
            assert.equal(Aircraft.isTooHigh(3001), true);
            assert.equal(Aircraft.isTooHigh('35000'), true);
        });

        it('never qualifies "ground" or a missing/non-numeric altitude', () => {
            assert.equal(Aircraft.isTooHigh('ground'), true);
            assert.equal(Aircraft.isTooHigh(undefined), true);
            assert.equal(Aircraft.isTooHigh(null), true);
            assert.equal(Aircraft.isTooHigh(''), true);
            assert.equal(Aircraft.isTooHigh('abc'), true);
            assert.equal(Aircraft.isTooHigh(NaN), true);
        });

        it('uses alt_geom only when alt_baro is absent', () => {
            assert.equal(Aircraft.isTooHigh(undefined, 1000), false);
            assert.equal(Aircraft.isTooHigh(null, 1000), false);
            assert.equal(Aircraft.isTooHigh('', 1000), false);
            assert.equal(Aircraft.isTooHigh(undefined, 5000), true);
            assert.equal(Aircraft.isTooHigh(5000, 1000), true, 'alt_baro wins when present');
            assert.equal(Aircraft.isTooHigh('ground', 1000), true, '"ground" is present, not absent');
            assert.equal(Aircraft.isTooHigh(undefined, undefined), true);
        });

        it('reads NOTIFY_ALTITUDE at call time', () => {
            env.NOTIFY_ALTITUDE = '500';
            try {
                assert.equal(Aircraft.isTooHigh(1000), true);
            } finally {
                env.NOTIFY_ALTITUDE = '3000';
            }
        });
    });

    describe('isTooFar', () => {
        it('accepts distances within NOTIFY_DISTANCE', () => {
            assert.equal(Aircraft.isTooFar(0), false);
            assert.equal(Aircraft.isTooFar(0.5), false);
        });

        it('rejects distances beyond it and unknown distances', () => {
            assert.equal(Aircraft.isTooFar(0.51), true);
            assert.equal(Aircraft.isTooFar(null), true);
            assert.equal(Aircraft.isTooFar(NaN), true);
            assert.equal(Aircraft.isTooFar(Infinity), true);
        });
    });

    describe('shouldNotify', () => {
        it('notifies a close, low aircraft and explains why not otherwise', async () => {
            const near = new Aircraft({ hex: 'a', flight: 'UAL1 ', alt_baro: 1000 }).setDistanceFromReceiver(0.2);
            assert.equal(await near.shouldNotify(), true);
            assert.equal(near.callsign, 'UAL1');

            const far = new Aircraft({ hex: 'b', alt_baro: 'ground' }).setDistanceFromReceiver(3);
            assert.equal(await far.shouldNotify(), false);
            assert.equal(far.notifyReason, 'Too far away; Too high');
        });
    });
});
