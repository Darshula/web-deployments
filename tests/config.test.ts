import test from 'node:test';
import assert from 'node:assert/strict';
import { parseManifest } from '../src/config.js';
import { createRoutes } from '../src/routes.js';

const sample = `projects:
  - id: opengl
    source: { repository: Darshula/OpenGLGameEngine, asset: '*-webgl.zip' }
    hosting:
      - { domain: tanmay.pfolio.dev, path: /OpenGLGameEngine/ }
  - id: portfolio
    source: { repository: Darshula/portfolio, asset: '*.zip' }
    hosting:
      - { domain: tanmay.pfolio.dev, path: / }
      - { domain: demo.pfolio.dev, path: / }
`;

test('manifest defaults and host/path routes', () => {
  const manifest = parseManifest(sample);
  assert.equal(manifest.projects[0]?.project.source.release, 'latest');
  assert.equal(manifest.projects[0]?.output.entrypoint, 'index.html');
  const rules = createRoutes(manifest);
  assert.deepEqual(rules.rewrites[0], {
    source: '/OpenGLGameEngine/',
    destination: '/__sites/opengl/index.html',
    has: [{ type: 'host', value: 'tanmay.pfolio.dev' }],
  });
  assert.equal(rules.redirects[0]?.source, '/OpenGLGameEngine');
  assert.equal(rules.rewrites.at(-1)?.destination, '/__sites/portfolio/:path*');
});

test('duplicate mounts rejected', () => {
  assert.throws(() => parseManifest(sample.replace('demo.pfolio.dev', 'tanmay.pfolio.dev')), /Duplicate route/);
});

test('invalid and unsafe mounts rejected', () => {
  for (const bad of ['/foo', '/foo/../', '/foo/:id/', '/foo bar/']) {
    assert.throws(() => parseManifest(sample.replace('/OpenGLGameEngine/', bad)));
  }
});

test('domain host is normalized', () => {
  assert.equal(parseManifest(sample.replace('demo.pfolio.dev', 'DEMO.PFOLIO.DEV')).projects[1]?.project.hosting[1]?.domain, 'demo.pfolio.dev');
});

test('supports both legacy and explicit static configuration', () => {
  const implicit = parseManifest(sample).projects[0];
  assert.equal(implicit?.project.type, 'static');
  assert.equal(implicit?.project.source.provider, 'github');
  const explicit = parseManifest(`projects:
  - id: app
    type: static
    source: { provider: github, repository: owner/repo, asset: app.zip }
    hosting: { domain: app.example.com, path: / }
    entrypoint: pages/app.HTML
`).projects[0];
  assert.equal(explicit?.output.entrypoint, 'pages/app.HTML');
  assert.deepEqual(explicit?.project.hosting, [{ domain: 'app.example.com', path: '/' }]);
});

test('rejects unsupported deployment types and invalid adapter options', () => {
  assert.throws(() => parseManifest(sample.replace('id: opengl', 'id: opengl\n    type: serverless')), /opengl.*Unknown deployment type "serverless"/);
  for (const [option, failure] of [
    ['spa: true', /SPA fallback is not supported/],
    ['entrypoint: ../another/index.html', /Dot path segments are forbidden/],
    ['entrypoint: index.js', /Entrypoint must end in .html/],
    ['entrypiont: index.html', /Unrecognized key/],
  ] as const) {
    assert.throws(() => parseManifest(sample.replace('id: opengl', `id: opengl\n    ${option}`)), failure);
  }
  assert.throws(() => parseManifest(sample.replace('*-webgl.zip', 'build.tar')), /source.asset must match a ZIP filename/);
  assert.throws(() => parseManifest(sample.replace('id: portfolio', 'id: opengl')), /Duplicate project id: opengl/);
});
