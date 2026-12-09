import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import storage from 'node-persist';
import Logger from '../src/logger';

// Keep test output readable. Tests that assert on logging mock Logger.warn etc.
// directly, which still records calls at any level.
export function silenceLogs(): void {
    Logger.minLevel = Logger.levels.SILENT;
}

// Points the node-persist singleton at a fresh temp dir. Returns a cleanup function.
export async function useTempStorage(): Promise<() => Promise<void>> {
    const dir = await mkdtemp(join(tmpdir(), 'flightalert-test-'));
    await storage.init({ dir, ttl: true, forgiveParseErrors: true, writeQueue: false, expiredInterval: 0 });
    return async () => {
        await rm(dir, { recursive: true, force: true });
    };
}
