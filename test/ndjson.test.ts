import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { NdjsonParser } from '../src/ndjson';
import Logger from '../src/logger';
import { silenceLogs } from './helpers';

silenceLogs();

describe('NdjsonParser', () => {
    let parser: NdjsonParser;
    beforeEach(() => { parser = new NdjsonParser(); });

    it('returns every object in a chunk holding several lines', () => {
        const out = parser.push('{"hex":"a"}\n{"hex":"b"}\n{"hex":"c"}\n');
        assert.deepEqual(out.map(o => o.hex), ['a', 'b', 'c']);
    });

    it('holds a partial line until the next chunk completes it', () => {
        assert.deepEqual(parser.push('{"hex":"a"}\n{"hex":"b",'), [{ hex: 'a' }]);
        assert.deepEqual(parser.push('"flight":"UAL1"}\n'), [{ hex: 'b', flight: 'UAL1' }]);
    });

    it('emits an unterminated final line once it is complete JSON', () => {
        assert.deepEqual(parser.push('{"hex":"a"}'), [{ hex: 'a' }]);
        assert.deepEqual(parser.push('\n'), [], 'not emitted twice');
    });

    it('reassembles a multi-byte UTF-8 character split across chunks', () => {
        const bytes = Buffer.from('{"flight":"Zürich"}\n', 'utf8');
        const split = bytes.indexOf(0xc3) + 1; // between the two bytes of "ü"
        assert.deepEqual(parser.push(bytes.subarray(0, split)), []);
        assert.deepEqual(parser.push(bytes.subarray(split)), [{ flight: 'Zürich' }]);
    });

    it('flattens arrays and ignores non-object values', () => {
        const out = parser.push('[{"hex":"a"},{"hex":"b"},3,null]\n42\n"str"\n');
        assert.deepEqual(out, [{ hex: 'a' }, { hex: 'b' }]);
    });

    it('repairs slightly malformed lines', () => {
        assert.deepEqual(parser.push("{hex: 'a', alt_baro: 1000,}\n"), [{ hex: 'a', alt_baro: 1000 }]);
    });

    it('drops garbage with a warning and keeps going', () => {
        const warn = mock.method(Logger, 'warn', () => {});
        try {
            const out = parser.push('\u0000\u0001}}}{{{\n{"hex":"ok"}\n');
            assert.deepEqual(out.at(-1), { hex: 'ok' });
            assert.ok(out.every(o => typeof o === 'object' && !Array.isArray(o)));
        } finally {
            warn.mock.restore();
        }
    });

    it('skips blank lines', () => {
        assert.deepEqual(parser.push('\n\n  \n{"hex":"a"}\n\n'), [{ hex: 'a' }]);
    });

    it('discards an oversized buffer with no line break', () => {
        const warn = mock.method(Logger, 'warn', () => {});
        try {
            parser.push('{"x":"' + 'a'.repeat(1_000_001));
            assert.equal(warn.mock.callCount(), 1);
            assert.deepEqual(parser.push('{"hex":"a"}\n'), [{ hex: 'a' }], 'recovers on the next line');
        } finally {
            warn.mock.restore();
        }
    });
});
