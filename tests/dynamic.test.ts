import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { assemble, assembleServices } from '../src/build.js';
import { parseManifest } from '../src/config.js';

const yaml = `projects:
  - id: dashboard
    type: dynamic
    source: { repository: fixture/dashboard, asset: app.zip }
    hosting:
      - { domain: test.example.com, path: /dashboard/ }
      - { domain: dashboard.example.com, path: /dashboard/ }
    image: node:22-slim
    build: [npm, ci, --omit=dev]
    command: [node, server.mjs, 'an argument with spaces', '$PORT']
  - id: home
    source: { repository: fixture/home, asset: app.zip }
    hosting: { domain: test.example.com, path: / }
`;

function releaseFixture(filename: string, content: string): Buffer {
  const zip = new AdmZip();
  zip.addFile(filename, Buffer.from(content));
  return zip.toBuffer();
}

test('assembles a Vercel Services bundle with isolated dynamic code, static files and routes', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dynamic-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dashboard = releaseFixture('server.mjs', `
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
assert.deepEqual(process.argv.slice(2), ['an argument with spaces', '$PORT']);
const server = createServer((req, res) => res.end(req.url));
server.listen(0, '127.0.0.1', async () => {
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/dashboard/live?name=test');
    assert.equal(await response.text(), '/dashboard/live?name=test');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
`);
  const home = releaseFixture('index.html', '<h1>Home</h1>');
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const artifact = url.pathname.includes('/dashboard') ? dashboard : home;
    if (url.hostname === 'api.github.com') {
      const app = artifact === dashboard ? 'dashboard' : 'home';
      return Response.json({
        tag_name: 'v1',
        assets: [{
          name: 'app.zip', size: artifact.length,
          digest: `sha256:${createHash('sha256').update(artifact).digest('hex')}`,
          browser_download_url: `https://downloads.example.com/${app}.zip`,
          url: `https://api.github.com/repos/fixture/${app}/releases/assets/1`,
        }],
      });
    }
    return new Response(new Uint8Array(artifact));
  };

  const manifest = parseManifest(yaml);
  const bundle = path.join(dir, 'bundle');
  await assembleServices(manifest, bundle, fetcher);
  const dockerfile = await readFile(path.join(bundle, 'apps/dashboard/Dockerfile'), 'utf8');
  assert.match(dockerfile, /^FROM node:22-slim\nWORKDIR \/app\nCOPY app\/ \/app\/\nRUN \["npm","ci","--omit=dev"\]/);
  assert.match(dockerfile, /ENV PORT=80\nEXPOSE 80/);
  const command = dockerfile.split('\n').find((line) => line.startsWith('ENTRYPOINT '));
  assert.equal(command, 'ENTRYPOINT ["node","server.mjs","an argument with spaces","$PORT"]');
  const args: string[] = JSON.parse(command.slice('ENTRYPOINT '.length));
  await promisify(execFile)(process.execPath, args.slice(1), {
    cwd: path.join(bundle, 'apps/dashboard/app'),
    timeout: 5_000,
  });

  const publicDir = path.join(bundle, 'static-files/public');
  assert.deepEqual(await readdir(path.join(publicDir, '__sites')), ['home']);
  assert.equal(await readFile(path.join(publicDir, '__sites/home/index.html'), 'utf8'), '<h1>Home</h1>');
  const config = JSON.parse(await readFile(path.join(bundle, 'vercel.json'), 'utf8'));
  assert.deepEqual(config.services.app_dashboard, {
    root: 'apps/dashboard', runtime: 'container', entrypoint: 'Dockerfile',
  });
  assert.equal(config.services.deployment_files.outputDirectory, 'public');
  assert.deepEqual(config.rewrites, [
    { source: '/__meta/releases.json', destination: { service: 'deployment_files' } },
    ...['dashboard.example.com', 'test.example.com'].map((domain) => ({
      source: '/dashboard/:path(.*)', destination: { service: 'app_dashboard' }, has: [{ type: 'host', value: domain }],
    })),
    { source: '/', destination: { service: 'deployment_files', path: '/__sites/home/index.html' }, has: [{ type: 'host', value: 'test.example.com' }] },
    { source: '/:path*', destination: { service: 'deployment_files', path: '/__sites/home/:path*' }, has: [{ type: 'host', value: 'test.example.com' }] },
  ]);
  assert.deepEqual(config.redirects.map(({ source, destination }: { source: string; destination: string }) => [source, destination]), [
    ['/dashboard', '/dashboard/'], ['/dashboard', '/dashboard/'],
  ]);
  const metadata = JSON.parse(await readFile(path.join(publicDir, '__meta/releases.json'), 'utf8'));
  assert.deepEqual(metadata.projects.map(({ id }: { id: string }) => id), ['dashboard', 'home']);
});

test('rejects unsafe image references, missing commands and the static-only build', async () => {
  assert.throws(() => parseManifest(yaml.replace('node:22-slim', '"node:22-slim\\nRUN arbitrary"')), /Expected an OCI base image/);
  assert.throws(() => parseManifest(yaml.replace(/command: \[.*\]/, 'command: []')), /command/);
  await assert.rejects(assemble(parseManifest(yaml)), /npm run build:services/);
});
