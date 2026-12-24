// Real files and HTTP transfers; only the database and media paths are faked.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { once } from 'node:events';
import { existsSync, statSync, utimesSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express from '../../backend/node_modules/express/index.js';
import { picrConfig } from '../../backend/config/picrConfig';
import type { FolderFields } from '../../backend/db/picrDb';
import { zipRequest } from '../../backend/express/zipRequest';
import {
  holdSelectedZip,
  selectedZipPath,
  selectedZipRetentionMs,
  sweepSelectedZips,
} from '../../backend/helpers/selectedZips';
import { prepareSelectedZip } from '../../backend/helpers/zip';
import { addToZipQueue, zipTaskStatus } from '../../backend/helpers/zipQueue';

const files = vi.hoisted(() => ({
  rows: [] as {
    id: number;
    name: string;
    relativePath: string;
    fileHash: string;
  }[],
}));
const folder = {
  id: 2,
  name: 'Gallery',
  relativePath: 'gallery',
} as FolderFields;

vi.mock('../../backend/db/picrDb.js', () => ({
  db: { query: { dbFile: { findMany: async () => files.rows } } },
  dbFolderForId: async () => folder,
}));
vi.mock('../../backend/logger.js', () => ({ log: vi.fn() }));
vi.mock('../../backend/filesystem/fileManager.js', () => ({
  fullPathForFile: (f: { name: string }) =>
    join(picrConfig.cachePath ?? '', f.name),
  fullPathMinus: (f: { name: string }) => f.name,
}));

const originalCachePath = picrConfig.cachePath;
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'picr-selected-zips-'));
  picrConfig.cachePath = directory;
  files.rows = ['one.jpg', 'two.jpg'].map((name, index) => ({
    id: index + 1,
    name,
    relativePath: 'gallery',
    fileHash: name,
  }));
  for (const { name } of files.rows)
    await writeFile(join(directory, name), `original ${name}`);
});
afterEach(async () => {
  picrConfig.cachePath = originalCachePath;
  await rm(directory, { recursive: true, force: true });
});

const build = async () => {
  const job = await prepareSelectedZip(folder, ['1', '2'], 7);
  addToZipQueue(job);
  await vi.waitFor(() =>
    expect(zipTaskStatus(folder, job.hash)?.status).toBe('Complete'),
  );
  return job.hash;
};
const age = (path: string) => {
  const old = new Date(Date.now() - selectedZipRetentionMs - 60_000);
  utimesSync(path, old, old);
};
const sweep = () => sweepSelectedZips(() => false);

test('repeat requests share an ID that other requesters and other files do not get', async () => {
  const id = async (ids: string[], requester: number) =>
    (await prepareSelectedZip(folder, ids, requester)).hash;
  const first = await id(['1', '2'], 7);
  expect(await id(['2', '1', '1'], 7)).toBe(first);
  expect(await id(['1', '2'], 8)).not.toBe(first);
  files.rows[0].fileHash = 'edited';
  expect(await id(['1', '2'], 7)).not.toBe(first);
});

test('empty, malformed and partly unavailable selections are rejected', async () => {
  await expect(prepareSelectedZip(folder, [], 7)).rejects.toThrow('Invalid');
  await expect(prepareSelectedZip(folder, ['1x'], 7)).rejects.toThrow(
    'Invalid',
  );
  await expect(prepareSelectedZip(folder, ['1', '2', '3'], 7)).rejects.toThrow(
    'unavailable',
  );
});

test('a download can resume and be repeated, and each use restarts the retention period', async () => {
  const hash = await build();
  const app = express();
  app.get('/zip/:folderId/:hash/:filename', zipRequest as never);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/zip/2/${hash}/Gallery.zip`;
    const whole = Buffer.from(await (await fetch(url)).arrayBuffer());
    age(selectedZipPath(hash));
    const resumed = await fetch(url, { headers: { Range: 'bytes=100-' } });
    expect(resumed.status).toBe(206);
    expect(Buffer.from(await resumed.arrayBuffer())).toEqual(
      whole.subarray(100),
    );
    await sweep();
    expect(existsSync(selectedZipPath(hash))).toBe(true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('cleanup removes only what has been idle for the retention period', async () => {
  const hash = await build();
  const path = selectedZipPath(hash);
  await sweep();
  expect(existsSync(path)).toBe(true);

  const release = holdSelectedZip(hash);
  age(path);
  await sweep();
  expect(existsSync(path)).toBe(true);
  release();
  expect(Date.now() - statSync(path).mtimeMs).toBeLessThan(60_000);

  age(path);
  await sweep();
  expect(existsSync(path)).toBe(false);
  expect(zipTaskStatus(folder, hash)).toBeUndefined();
});

test('cleanup removes writes abandoned by a restart, but not running ones or other files', async () => {
  const hash = 's-' + 'a'.repeat(64);
  const partial = `${selectedZipPath(hash)}.1234.partial`;
  const unrelated = join(dirname(partial), 'notes.txt');
  await mkdir(dirname(partial), { recursive: true });
  for (const path of [partial, unrelated]) {
    await writeFile(path, 'x');
    age(path);
  }
  await sweepSelectedZips((building) => building === hash);
  expect(existsSync(partial)).toBe(true);
  await sweep();
  expect(existsSync(partial)).toBe(false);
  expect(existsSync(unrelated)).toBe(true);
});
