import { lstat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ContainerOutput, DeploymentAdapter } from '../deployment.js';
import { extractZip } from '../extract.js';

// Accept image references, including registry ports, tags and SHA-256 pins.
const imageReference = /^(?:[a-z0-9.-]+(?::[0-9]+)?\/)?(?:[a-z0-9]+(?:[._-]+[a-z0-9]+)*\/)*[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;
const argv = z.tuple([
  z.string().refine((value) => value.trim().length > 0, 'Expected an executable name'),
], z.string()).refine((args) => args.every((arg) => !arg.includes('\0')), 'Arguments must not contain NUL');

const options = z.object({
  image: z.string().regex(imageReference, 'Expected an OCI base image reference such as node:22-slim'),
  command: argv,
  build: argv.optional(),
}).strict();

export const dynamicDeploymentAdapter: DeploymentAdapter<
  z.output<typeof options>, { fileCount: number }, ContainerOutput
> = {
  type: 'dynamic',
  options,
  describe(project) {
    if (!project.source.asset.endsWith('.zip')) throw new Error('source.asset must match a ZIP filename for dynamic deployments');
    return { kind: 'container', entrypoint: 'Dockerfile' };
  },
  async prepare({ artifact, directory }, { image, build, command }) {
    const app = path.join(directory, 'app');
    await mkdir(app);
    const fileCount = await extractZip(artifact, app);
    if (!fileCount) throw new Error('Dynamic archive must contain application files');

    const instructions = [
      `FROM ${image}`,
      'WORKDIR /app',
      'COPY app/ /app/',
      ...(build ? [`RUN ${JSON.stringify(build)}`] : []),
      'ENV PORT=80',
      'EXPOSE 80',
      // Override an inherited entrypoint and preserve the user-supplied argument boundaries.
      `ENTRYPOINT ${JSON.stringify(command)}`,
      'CMD []',
    ];
    await writeFile(path.join(directory, 'Dockerfile'), instructions.join('\n') + '\n', { flag: 'wx' });
    return { fileCount };
  },
  async validateOutput({ directory }, { entrypoint }) {
    if (!(await lstat(path.join(directory, entrypoint))).isFile()) {
      throw new Error('Expected a generated Dockerfile');
    }
  },
};
