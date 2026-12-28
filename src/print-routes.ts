import { loadManifest } from './config.js';
import { createRoutes } from './routes.js';
console.log(JSON.stringify(createRoutes(loadManifest()), null, 2));
