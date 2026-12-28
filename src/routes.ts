import { lstat, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { VercelConfig } from '@vercel/config/v1';
import { validateProjects, type Manifest } from './config.js';
import type { PreparedDeployment } from './deployment.js';
import { projectId, relativeFile } from './paths.js';

type RoutingConfig = Required<Pick<VercelConfig, 'redirects' | 'rewrites'>>;
const sitesDirectory = '__sites';
const filesService = 'deployment_files';
const filesRoot = 'static-files';
const releaseManifest = '/__meta/releases.json';
export const vercelOutputDirectory = 'public';
export const vercelBundleDirectory = 'vercel-bundle';

export function usesContainers(manifest: Manifest): boolean {
  return manifest.projects.some(({ output }) => output.kind === 'container');
}

function serviceName(id: string): string {
  return `app_${projectId.parse(id).replaceAll('-', '_')}`;
}

export function createRoutes(manifest: Manifest, services = usesContainers(manifest)): RoutingConfig {
  validateProjects(manifest.projects.map(({ project }) => project));
  const mounts = manifest.projects.flatMap(({ project, output }) => {
    relativeFile.parse(output.entrypoint);
    return project.hosting.map(({ domain, path }) => ({ id: project.id, domain, path, output }));
  }).sort((a, b) => b.path.length - a.path.length || a.domain.localeCompare(b.domain));

  const rewrites: RoutingConfig['rewrites'] = [];
  const redirects: RoutingConfig['redirects'] = [];
  if (services) rewrites.push({ source: releaseManifest, destination: { service: filesService } });
  for (const { id, domain, path, output } of mounts) {
    const has = [{ type: 'host' as const, value: domain }];
    if (path !== '/') {
      redirects.push({ source: path.slice(0, -1), destination: path, permanent: true, has });
    }
    if (output.kind === 'container') {
      // Service destinations without a path pass the original request URL to the app.
      // The capture accepts an empty suffix so the trailing-slash entry URL also reaches the service.
      rewrites.push({ source: `${path}:path(.*)`, destination: { service: serviceName(id) }, has });
    } else {
      const target = `/${sitesDirectory}/${id}`;
      const entry = `${target}/${output.entrypoint}`;
      const assets = `${target}/:path*`;
      rewrites.push({ source: path, destination: services ? { service: filesService, path: entry } : entry, has });
      rewrites.push({ source: `${path}:path*`, destination: services ? { service: filesService, path: assets } : assets, has });
    }
  }
  return { rewrites, redirects };
}

export function createVercelConfig(manifest: Manifest): VercelConfig {
  if (usesContainers(manifest)) {
    throw new Error('Dynamic projects require a Vercel Services bundle. Run npm run build:services and deploy vercel-bundle.');
  }
  return {
    framework: null,
    installCommand: 'npm ci --include=dev',
    buildCommand: 'npm run build',
    outputDirectory: vercelOutputDirectory,
    ...createRoutes(manifest),
  };
}

export function createServicesConfig(manifest: Manifest): VercelConfig {
  const services: NonNullable<VercelConfig['services']> = {
    [filesService]: {
      root: filesRoot,
      outputDirectory: vercelOutputDirectory,
      installCommand: '',
      buildCommand: '',
    },
  };
  for (const { project, output } of manifest.projects) {
    if (output.kind === 'container') {
      services[serviceName(project.id)] = {
        root: `apps/${project.id}`,
        runtime: 'container',
        entrypoint: output.entrypoint,
      };
    }
  }
  return { services, ...createRoutes(manifest, true) };
}

export interface VercelLayout {
  readonly publicRoot: string;
  stageProject(stage: string, id: string, directory: string, prepared: PreparedDeployment): Promise<void>;
  finish(stage: string): Promise<void>;
}

export function createVercelLayout(manifest: Manifest, bundle: boolean): VercelLayout {
  const config = bundle ? createServicesConfig(manifest) : createVercelConfig(manifest);
  const publicRoot = bundle ? path.join(filesRoot, vercelOutputDirectory) : '.';
  return {
    publicRoot,
    async stageProject(stage, id, directory, { output }) {
      projectId.parse(id);
      const destination = output.kind === 'container'
        ? path.join(stage, 'apps', id)
        : path.join(stage, publicRoot, sitesDirectory, id);
      const entry = path.join(directory, relativeFile.parse(output.entrypoint));
      if (!(await lstat(directory)).isDirectory() || !(await lstat(entry)).isFile()) {
        throw new Error('Expected a deployment directory containing the declared entry file');
      }
      await mkdir(path.dirname(destination), { recursive: true });
      await rename(directory, destination);
    },
    async finish(stage) {
      if (bundle) await writeFile(path.join(stage, 'vercel.json'), JSON.stringify(config, null, 2) + '\n');
    },
  };
}
