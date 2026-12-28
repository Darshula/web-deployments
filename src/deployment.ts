import type { z } from 'zod';
import type { Project } from './config.js';

export interface DirectoryOutput {
  readonly kind: 'directory';
  readonly entrypoint: string;
}

export interface ContainerOutput {
  readonly kind: 'container';
  readonly entrypoint: 'Dockerfile';
}

export type DeploymentOutput = DirectoryOutput | ContainerOutput;

export interface PreparationContext {
  readonly artifact: Buffer;
  readonly directory: string;
}

export interface DeploymentAdapter<
  TOptions, TPrepared extends { fileCount: number }, TOutput extends DeploymentOutput = DirectoryOutput,
> {
  readonly type: string;
  readonly options: z.ZodType<TOptions>;
  describe(project: Project, options: TOptions): TOutput;
  prepare(context: PreparationContext, options: TOptions): Promise<TPrepared>;
  validateOutput(context: PreparationContext, output: TOutput, prepared: TPrepared): Promise<void>;
}

export interface PreparedDeployment {
  readonly output: DeploymentOutput;
  readonly fileCount: number;
}

export interface DeploymentPlan {
  readonly project: Project;
  readonly output: DeploymentOutput;
  prepare(context: PreparationContext): Promise<PreparedDeployment>;
}

type BindAdapter = (project: Project, options: unknown) => DeploymentPlan;

export class AdapterRegistry {
  private readonly adapters = new Map<string, BindAdapter>();

  register<TOptions, TPrepared extends { fileCount: number }, TOutput extends DeploymentOutput>(
    adapter: DeploymentAdapter<TOptions, TPrepared, TOutput>,
  ): this {
    if (this.adapters.has(adapter.type)) throw new Error(`Duplicate deployment adapter: ${adapter.type}`);
    this.adapters.set(adapter.type, (project, rawOptions) => {
      const options = adapter.options.parse(rawOptions);
      const output = adapter.describe(project, options);
      return {
        project,
        output,
        async prepare(context) {
          const prepared = await adapter.prepare(context, options);
          await adapter.validateOutput(context, output, prepared);
          return { output, fileCount: prepared.fileCount };
        },
      };
    });
    return this;
  }

  resolve(project: Project, options: unknown): DeploymentPlan {
    const bind = this.adapters.get(project.type);
    if (!bind) {
      const supported = [...this.adapters.keys()].join(', ') || '(none)';
      throw new Error(`Unknown deployment type "${project.type}". Registered types: ${supported}`);
    }
    return bind(project, options);
  }
}
