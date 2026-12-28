import { lstatSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { DeploymentAdapter } from '../deployment.js';
import { extractZip } from '../extract.js';
import { relativeFile } from '../paths.js';

const options = z.object({
  entrypoint: relativeFile.refine((entry) => entry.toLowerCase().endsWith('.html'), 'Entrypoint must end in .html')
    .default('index.html'),
  spa: z.boolean().refine((enabled) => !enabled, 'SPA fallback is not supported; pre-render routes or set spa: false')
    .default(false),
}).strict();

export const staticDeploymentAdapter: DeploymentAdapter<z.output<typeof options>, { fileCount: number }> = {
  type: 'static',
  options,
  describe(project, { entrypoint }) {
    if (!project.source.asset.endsWith('.zip')) throw new Error('source.asset must match a ZIP filename for static deployments');
    return { kind: 'directory', entrypoint };
  },
  async prepare({ artifact, directory }) {
    return { fileCount: await extractZip(artifact, directory) };
  },
  async validateOutput({ directory }, { entrypoint }) {
    const entry = lstatSync(path.join(directory, entrypoint), { throwIfNoEntry: false });
    if (!entry?.isFile()) throw new Error(`Missing entry HTML: ${entrypoint}`);
  },
};
