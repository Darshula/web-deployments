import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadManifest, type Manifest } from './config.js';
import {
  createVercelLayout, vercelBundleDirectory, vercelOutputDirectory, type VercelLayout,
} from './routes.js';
import { resolveRelease, selectAsset, downloadAsset } from './github.js';

export interface BuiltRelease {
  id: string;
  repository: string;
  tag: string;
  asset: string;
  digest: string | null;
  assembledAt: string;
  fileCount: number;
}

/** Assemble all projects in temporary directories before replacing the deployment. */
export async function assemble(
  manifest: Manifest,
  outputDir = vercelOutputDirectory,
  fetcher: typeof fetch = fetch,
): Promise<BuiltRelease[]> {
  return assembleDeployment(manifest, createVercelLayout(manifest, false), outputDir, fetcher);
}

export async function assembleServices(
  manifest: Manifest,
  outputDir = vercelBundleDirectory,
  fetcher: typeof fetch = fetch,
): Promise<BuiltRelease[]> {
  return assembleDeployment(manifest, createVercelLayout(manifest, true), outputDir, fetcher);
}

async function assembleDeployment(
  manifest: Manifest,
  layout: VercelLayout,
  outputDir: string,
  fetcher: typeof fetch,
): Promise<BuiltRelease[]> {
  const resolvedOutput = path.resolve(outputDir);
  const parent = path.dirname(resolvedOutput);
  await mkdir(parent, { recursive: true });
  const stageRoot = await mkdtemp(path.join(parent, '.web-deployments-'));
  const stage = path.join(stageRoot, 'deployment');
  const releases: BuiltRelease[] = [];
  let preserveStage = false;

  try {
    for (const plan of manifest.projects) {
      const { id, source, type } = plan.project;
      let step = 'Resolve GitHub release';
      try {
        console.log(`[${id}] Resolving ${source.repository} (${source.release})`);
        const release = await resolveRelease(source, fetcher);
        step = 'Select release asset';
        const asset = selectAsset(release, source.asset);
        step = 'Download and verify artifact';
        console.log(`[${id}] Downloading ${asset.name}`);
        const artifact = await downloadAsset(asset, fetcher);

        step = `Prepare and validate ${type} output`;
        const directory = await mkdtemp(path.join(stageRoot, `project-${id}-`));
        const prepared = await plan.prepare({ artifact, directory });
        step = 'Stage Vercel output';
        await layout.stageProject(stage, id, directory, prepared);
        releases.push({
          id,
          repository: source.repository,
          tag: release.tag_name,
          asset: asset.name,
          digest: asset.digest ?? null,
          assembledAt: new Date().toISOString(),
          fileCount: prepared.fileCount,
        });
        console.log(`[${id}] Ready (${prepared.fileCount} files, ${release.tag_name})`);
      } catch (error) {
        throw new Error(`[${id}] ${step}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    }
    const metadata = path.join(stage, layout.publicRoot, '__meta');
    await mkdir(metadata, { recursive: true });
    await writeFile(path.join(metadata, 'releases.json'), JSON.stringify({ generatedAt: new Date().toISOString(), projects: releases }, null, 2) + '\n');

    await layout.finish(stage);

    // Keep concurrent local builds from interleaving the backup and replacement.
    const lock = path.join(parent, `.${path.basename(resolvedOutput)}.web-deployments-lock`);
    await mkdir(lock).catch((error: unknown) => {
      throw new Error(`Cannot acquire output lock at ${lock}`, { cause: error });
    });
    try {
      const backup = path.join(stageRoot, 'previous');
      const previousExists = existsSync(resolvedOutput);
      if (previousExists) await rename(resolvedOutput, backup);
      try {
        await rename(stage, resolvedOutput);
      } catch (error) {
        if (previousExists) {
          try {
            await rename(backup, resolvedOutput);
          } catch (restoreError) {
            preserveStage = true;
            throw new AggregateError([error, restoreError], `Could not restore deployment. Previous output is saved at ${backup}`);
          }
        }
        throw error;
      }
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
    console.log(`Created ${resolvedOutput} from ${releases.length} release(s).`);
    return releases;
  } finally {
    if (!preserveStage) await rm(stageRoot, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const build = process.argv.includes('--services') ? assembleServices : assemble;
  await build(loadManifest());
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
