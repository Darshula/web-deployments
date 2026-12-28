import { z } from 'zod';

export const projectId = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/, 'Use a lowercase slug starting with a letter');
export const relativeFile = z.string()
  .regex(/^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/, 'Expected a safe relative filename')
  .refine((name) => !name.split('/').some((part) => part === '.' || part === '..'), 'Dot path segments are forbidden');
