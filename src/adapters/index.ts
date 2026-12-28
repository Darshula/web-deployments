import { AdapterRegistry } from '../deployment.js';
import { staticDeploymentAdapter } from './static.js';
import { dynamicDeploymentAdapter } from './dynamic.js';

export function createAdapterRegistry(): AdapterRegistry {
  return new AdapterRegistry().register(staticDeploymentAdapter).register(dynamicDeploymentAdapter);
}
