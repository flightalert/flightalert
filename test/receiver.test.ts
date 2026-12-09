import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Receiver } from '../src/models/receiver';

describe('Receiver', () => {
    const receiver = new Receiver();

    describe('calculateCardinalDirection', () => {
        // The old bug (degrees passed to Math.sin/cos) only showed at some latitudes,
        // so sweep both hemispheres and a range of longitudes.
        const latitudes = [-60, -33, -12, 1, 12, 25, 30, 34, 38, 41, 45, 52, 60, 70];
        const longitudes = [-157, -118, -90, -3, 2, 87, 151, 179];
        const step = 0.01;

        for (const lat of latitudes) {
            it(`gives all 8 directions correctly at latitude ${lat}`, () => {
                // Scale longitude so an east/west step covers the same ground distance as north/south
                const k = 1 / Math.cos(lat * Math.PI / 180);
                for (const lon of longitudes) {
                    const dir = (east: number, north: number) =>
                        receiver.calculateCardinalDirection(lat, lon, lat + north * step, lon + east * step * k);
                    const got = [dir(0, 1), dir(1, 1), dir(1, 0), dir(1, -1), dir(0, -1), dir(-1, -1), dir(-1, 0), dir(-1, 1)];
                    assert.deepEqual(got, ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], `at ${lat},${lon}`);
                }
            });
        }

        it('returns null for missing coordinates', () => {
            assert.equal(receiver.calculateCardinalDirection(0, 0, 41, -87), null);
            assert.equal(receiver.calculateCardinalDirection(41, -87, NaN, -87), null);
        });
    });

    describe('distanceTo', () => {
        it('is null until initialized', () => {
            assert.equal(new Receiver().distanceTo(41, -87), null);
        });

        it('returns nautical miles from the receiver', () => {
            const r = new Receiver();
            r.initialized = true;
            r.receiverData = { lat: 41, lon: -87, refresh: 1, history: 1 };
            assert.equal(r.distanceTo(41, -87), 0);
            // One minute of latitude is one nautical mile
            assert.ok(Math.abs(r.distanceTo(41 + 1 / 60, -87)! - 1) < 0.01);
            assert.equal(r.distanceTo(0, -87), null, 'missing lat');
        });
    });
});
