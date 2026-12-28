import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { z } from 'zod';
import { createAdapterRegistry } from './adapters/index.js';
import type { AdapterRegistry, DeploymentPlan } from './deployment.js';
import { projectId } from './paths.js';

const repository = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'Expected GitHub owner/repository')
  .refine((name) => !name.split('/').some((part) => part === '.' || part === '..'), 'Expected GitHub owner/repository');
const domain = z.string().min(1).transform((s) => s.toLowerCase()).pipe(
  z.string().regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Expected a DNS hostname without protocol or port')
);
const mountPath = z.string()
  .regex(/^\/(?:[A-Za-z0-9._~-]+\/)*$/, 'Path must begin and end with /; use unencoded safe URL segments')
  .refine((mount) => !mount.split('/').some((part) => part === '.' || part === '..'), 'Dot path segments are forbidden');

const source = z.object({
  provider: z.literal('github').default('github'),
  repository,
  release: z.string().min(1).default('latest'),
  asset: z.string().min(1).max(255).refine((pattern) => !/[/\\\x00-\x1f]/.test(pattern), 'Expected an asset filename or glob'),
}).strict();

const hosting = z.object({ domain, path: mountPath }).strict();
const projectSchema = z.object({
  id: projectId,
  type: z.string().min(1).default('static'),
  source,
  hosting: z.union([z.array(hosting).min(1), hosting.transform((destination) => [destination])]),
}).loose();
const manifestSchema = z.object({ projects: z.array(projectSchema).min(1) }).strict();

export type ArtifactSource = z.infer<typeof source>;
export type Hosting = z.infer<typeof hosting>;
export interface Project {
  readonly id: string;
  readonly type: string;
  readonly source: ArtifactSource;
  readonly hosting: readonly Hosting[];
}
export interface Manifest {
  readonly projects: readonly DeploymentPlan[];
}

export function validateProjects(projects: readonly Project[]): void {
  const ids = new Set<string>();
  const mounts = new Map<string, string>();
  for (const project of projects) {
    projectId.parse(project.id);
    if (ids.has(project.id)) throw new Error(`Duplicate project id: ${project.id}`);
    ids.add(project.id);
    for (const host of project.hosting) {
      const key = `${host.domain}${host.path}`;
      if (mounts.has(key)) throw new Error(`Duplicate route: ${key} (${mounts.get(key)} and ${project.id})`);
      mounts.set(key, project.id);
    }
  }
}

export function parseManifest(content: string, registry: AdapterRegistry = createAdapterRegistry()): Manifest {
  const manifest = manifestSchema.parse(YAML.parse(content));
  const projects = manifest.projects.map(({ id, type, source, hosting, ...options }) => {
    try {
      return registry.resolve({ id, type, source, hosting }, options);
    } catch (error) {
      throw new Error(`[${id}] Configuration: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  });
  validateProjects(projects.map(({ project }) => project));
  return { projects };
}

export function loadManifest(filename = 'projects.yaml', registry?: AdapterRegistry): Manifest {
  return parseManifest(readFileSync(filename, 'utf8'), registry);
}
