import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { extractZip } from '../src/extract.js';
import { selectAsset } from '../src/github.js';

test('extracts nested HTML and assets', async () => {
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from('<h1>hello</h1>'));
  zip.addFile('assets/app.js', Buffer.from('console.log(1)'));
  const dir = await mkdtemp(path.join(tmpdir(), 'zip-test-'));
  try {
    assert.equal(await extractZip(zip.toBuffer(), dir), 2);
    assert.equal(await readFile(path.join(dir, 'assets/app.js'), 'utf8'), 'console.log(1)');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('selects exact single matching web asset', () => {
  const release = { tag_name: '1.2.0', html_url: '', assets: [
    { name: 'build-1.2.0-webgl.zip', size: 2, browser_download_url: '', url: '' },
    { name: 'windows.zip', size: 2, browser_download_url: '', url: '' },
  ] };
  assert.equal(selectAsset(release, '*-webgl.zip').name, 'build-1.2.0-webgl.zip');
  assert.throws(() => selectAsset(release, '*.zip'), /exactly one/);
});

test('rejects unsafe entry paths before writing any files', async (t) => {
  const parent = await mkdtemp(path.join(tmpdir(), 'zip-unsafe-test-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from('demo'));
  const unsafe = zip.addFile('outside.html', Buffer.from('unsafe entry'));
  unsafe.entryName = '../outside.html';
  await assert.rejects(extractZip(zip.toBuffer(), path.join(parent, 'output')), /Unsafe ZIP entry path/);
  assert.deepEqual(await readdir(parent), []);
});
