import { loadManifest } from './config.js';
import { createRoutes } from './routes.js';
const manifest = loadManifest();
const rules = createRoutes(manifest);
console.log(`Valid: ${manifest.projects.length} projects, ${rules.rewrites.length} rewrites, ${rules.redirects.length} redirects.`);
for (const { project } of manifest.projects) {
  for (const host of project.hosting) console.log(`  ${project.id}: https://${host.domain}${host.path}`);
}
