import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { AdapterRegistry } from '../src/deployment.js';
import { staticDeploymentAdapter } from '../src/adapters/static.js';
import type { Project } from '../src/config.js';

const project: Project = {
  id: 'demo',
  type: 'static',
  source: { provider: 'github', repository: 'test/demo', release: 'latest', asset: '*.zip' },
  hosting: [{ domain: 'demo.example.com', path: '/' }],
};

test('registry binds validated adapter options and rejects duplicate and unknown types', () => {
  const registry = new AdapterRegistry().register(staticDeploymentAdapter);
  const plan = registry.resolve(project, { entrypoint: 'pages/demo.html' });
  assert.deepEqual(plan.output, { kind: 'directory', entrypoint: 'pages/demo.html' });
  assert.throws(() => registry.register(staticDeploymentAdapter), /Duplicate deployment adapter: static/);
  assert.throws(
    () => registry.resolve({ ...project, type: 'unknown' }, {}),
    /Unknown deployment type "unknown".*Registered types: static/,
  );
});

test('static adapter validates HTML and writes nested assets only within its own output', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'static-adapter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = path.join(root, 'first');
  const second = path.join(root, 'second');
  await mkdir(first);
  await mkdir(second);
  const zip = new AdmZip();
  zip.addFile('pages/demo.html', Buffer.from('<h1>Demo</h1>'));
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  zip.addFile('assets/nested/demo.wasm', wasm);
  const registry = new AdapterRegistry().register(staticDeploymentAdapter);
  const plan = registry.resolve(project, { entrypoint: 'pages/demo.html' });
  const prepared = await plan.prepare({ directory: first, artifact: zip.toBuffer() });
  assert.deepEqual(prepared, { output: plan.output, fileCount: 2 });
  assert.deepEqual(await readFile(path.join(first, 'assets/nested/demo.wasm')), wasm);
  assert.deepEqual(await readdir(second), []);

  await assert.rejects(plan.prepare({ directory: second, artifact: Buffer.from('invalid archive') }), /zip|format/i);
  await assert.rejects(
    registry.resolve(project, {}).prepare({ directory: second, artifact: zip.toBuffer() }),
    /Missing entry HTML: index.html/,
  );
  assert.equal(await readFile(path.join(first, 'pages/demo.html'), 'utf8'), '<h1>Demo</h1>');
});
