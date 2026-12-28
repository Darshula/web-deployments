import { loadManifest } from './src/config.js';
import { createVercelConfig } from './src/routes.js';

export const config = createVercelConfig(loadManifest());
