import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { z } from 'zod';
import { createAdapterRegistry } from '../src/adapters/index.js';
import { createVercelConfig } from '../src/routes.js';
import { assemble } from '../src/build.js';
import { parseManifest } from '../src/config.js';

const project = parseManifest(`projects:
  - id: testsite
    source: { repository: testowner/testrepo, asset: '*-webgl.zip' }
    hosting:
      - { domain: test.example.com, path: /game/ }
`);

test('assembles website with fetched release, files, and metadata', async (t) => {
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from('<html>game</html>'));
  zip.addFile('assets/example.js', Buffer.from('hello'));
  const archive = zip.toBuffer();
  const digest = createHash('sha256').update(archive).digest('hex');
  const previousFetch = global.fetch;
  global.fetch = (async (url: string | URL | Request) => {
    if (String(url).includes('/releases/latest')) {
      return Response.json({ tag_name: 'v1.2.3', html_url: 'https://github.com/testowner/testrepo/releases/tag/v1.2.3', assets: [
        { name: 'release-webgl.zip', size: archive.length, digest: `sha256:${digest}`, browser_download_url: 'https://downloads.example.org/release.zip', url: 'https://api.github.com/assets/1' },
      ] });
    }
    if (String(url) === 'https://downloads.example.org/release.zip') return new Response(new Uint8Array(archive));
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  t.after(() => { global.fetch = previousFetch; });
  const dir = await mkdtemp(path.join(tmpdir(), 'hosting-test-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const result = await assemble(project, path.join(dir, 'public'));
  assert.equal(result[0]?.tag, 'v1.2.3');
  assert.equal(await readFile(path.join(dir, 'public/__sites/testsite/assets/example.js'), 'utf8'), 'hello');
  const meta = JSON.parse(await readFile(path.join(dir, 'public/__meta/releases.json'), 'utf8'));
  assert.equal(meta.projects[0].tag, 'v1.2.3');
});

const multiSiteYaml = `projects:
  - id: home
    source: { repository: fixture/home, asset: '*.zip' }
    hosting:
      - { domain: test.example.com, path: / }
      - { domain: other.example.com, path: / }
  - id: game
    type: static
    source: { repository: fixture/game, release: v2, asset: '*.zip' }
    hosting: { domain: test.example.com, path: /apps/game/ }
    entrypoint: pages/start.html
`;

function zipFixture(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content));
  return zip.toBuffer();
}

function releaseFixtures(
  artifacts: Record<string, Buffer>, requests: string[] = [], assetNames: Record<string, string> = {},
): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    if (url.hostname === 'api.github.com') {
      const id = url.pathname.split('/')[3] ?? '';
      const artifact = artifacts[id];
      if (!artifact) return new Response(null, { status: 404 });
      return Response.json({
        tag_name: url.pathname.endsWith('/latest') ? 'v1' : 'v2',
        assets: [{
          name: assetNames[id] ?? `${id}.zip`,
          size: artifact.length,
          digest: `sha256:${createHash('sha256').update(artifact).digest('hex')}`,
          browser_download_url: `https://downloads.example.com/${id}`,
          url: `https://api.github.com/repos/fixture/${id}/releases/assets/1`,
        }],
      });
    }
    const artifact = artifacts[url.pathname.slice(1)];
    return artifact ? new Response(new Uint8Array(artifact)) : new Response(null, { status: 404 });
  };
}

test('assembles multiple local fixture releases and generates compatible Vercel routing', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'multi-hosting-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifest = parseManifest(multiSiteYaml);
  const output = path.join(dir, 'public');
  const requests: string[] = [];
  const releases = await assemble(manifest, output, releaseFixtures({
    home: zipFixture({ 'index.html': '<h1>Home</h1>', 'assets/app.js': 'home' }),
    game: zipFixture({ 'pages/start.html': '<h1>Game</h1>', 'assets/app.js': 'game' }),
  }, requests));
  assert.deepEqual(requests, ['/repos/fixture/home/releases/latest', '/home', '/repos/fixture/game/releases/tags/v2', '/game']);
  assert.deepEqual(releases.map(({ id, tag, fileCount }) => ({ id, tag, fileCount })), [
    { id: 'home', tag: 'v1', fileCount: 2 },
    { id: 'game', tag: 'v2', fileCount: 2 },
  ]);
  assert.deepEqual(JSON.parse(await readFile(path.join(output, '__meta/releases.json'), 'utf8')).projects, releases);
  assert.equal(await readFile(path.join(output, '__sites/home/assets/app.js'), 'utf8'), 'home');
  assert.equal(await readFile(path.join(output, '__sites/game/assets/app.js'), 'utf8'), 'game');

  const config = createVercelConfig(manifest);
  const host = [{ type: 'host', value: 'test.example.com' }];
  const alias = [{ type: 'host', value: 'other.example.com' }];
  assert.equal(config.outputDirectory, 'public');
  assert.deepEqual(config.redirects, [{ source: '/apps/game', destination: '/apps/game/', permanent: true, has: host }]);
  assert.deepEqual(config.rewrites, [
    { source: '/apps/game/', destination: '/__sites/game/pages/start.html', has: host },
    { source: '/apps/game/:path*', destination: '/__sites/game/:path*', has: host },
    { source: '/', destination: '/__sites/home/index.html', has: alias },
    { source: '/:path*', destination: '/__sites/home/:path*', has: alias },
    { source: '/', destination: '/__sites/home/index.html', has: host },
    { source: '/:path*', destination: '/__sites/home/:path*', has: host },
  ]);
  assert.equal(await readFile(path.join(output, '__sites/game/pages/start.html'), 'utf8'), '<h1>Game</h1>');
});

test('selects an injected adapter and preserves previous output when another project fails', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'adapter-hosting-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const registry = createAdapterRegistry();
  const calls: string[] = [];
  registry.register({
    type: 'fixture',
    options: z.object({ filename: z.string() }).strict(),
    describe(_project, { filename }) {
      calls.push('describe');
      return { kind: 'directory', entrypoint: filename };
    },
    async prepare({ artifact, directory }, { filename }) {
      calls.push('prepare');
      await writeFile(path.join(directory, filename), artifact);
      return { fileCount: 1, filename };
    },
    async validateOutput({ directory }, output, prepared) {
      calls.push('validate');
      assert.equal(output.entrypoint, prepared.filename);
      assert.equal(await readFile(path.join(directory, prepared.filename), 'utf8'), 'fixture payload');
    },
  });
  const yaml = multiSiteYaml.replace('id: home', 'id: home\n    type: fixture\n    filename: result.txt')
    .replace("repository: fixture/home, asset: '*.zip'", "repository: fixture/home, asset: '*.txt'");
  const manifest = parseManifest(yaml, registry);
  const output = path.join(dir, 'public');
  await mkdir(output);
  await writeFile(path.join(output, 'previous.html'), 'previous deployment');
  const fetcher = releaseFixtures({
    home: Buffer.from('fixture payload'),
    game: zipFixture({ 'index.html': 'wrong entrypoint' }),
  }, [], { home: 'home.txt' });
  await assert.rejects(assemble(manifest, output, fetcher), /\[game\] Prepare and validate static output: Missing entry HTML/);
  assert.deepEqual(calls, ['describe', 'prepare', 'validate']);
  assert.deepEqual(await readdir(dir), ['public']);
  assert.deepEqual(await readdir(output), ['previous.html']);
  assert.equal(await readFile(path.join(output, 'previous.html'), 'utf8'), 'previous deployment');
});

test('rejects a checksum mismatch before preparing files', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'checksum-hosting-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifest = parseManifest(multiSiteYaml);
  const artifact = zipFixture({ 'index.html': 'original' });
  const fixture = releaseFixtures({ home: artifact });
  const fetcher: typeof fetch = (input, init) => String(input) === 'https://downloads.example.com/home'
    ? Promise.resolve(new Response(new Uint8Array(artifact.length)))
    : fixture(input, init);
  await assert.rejects(assemble(manifest, path.join(dir, 'public'), fetcher), /\[home\] Download and verify artifact: SHA-256 mismatch/);
  assert.deepEqual(await readdir(dir), []);
});
