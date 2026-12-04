import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { Swarm } from './swarm.mjs';
import { ModelGate } from './model-gate.mjs';
import { CoreStore } from './core/repository.mjs';
import { createResourceGates } from './core/resources.mjs';
export function createCoordinator({ dataDir, legacyOptions = {}, coreFactory }) {
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(join(dataDir, 'hive.sqlite'));
  let legacy, core, models, gates;
  try {
    models = new ModelGate(legacyOptions.modelConcurrency || 8);
    gates = createResourceGates({ models, processLimit: legacyOptions.workerLimit || 16 });
    const repository = new CoreStore(store);
    legacy = new Swarm({ ...legacyOptions, dataDir, store, models });
    core = coreFactory ? coreFactory({ repository, models, gates, dataDir, store }) : repository;
    let closed = false, closing;
    const services = [];
    const finish = () => { gates.close(); models.close(); store.close(); closed = true; };
    return { store, legacy, core, models, gates, addService(service) { if (closed || closing) throw Error('Coordinator is closing'); services.push(service); }, close() {
      if (closed) return;
      if (closing) return closing;
      legacy.close();
      const result = core.close?.();
      if (result?.then || services.length) {
        closing = Promise.allSettled([result, ...services.map(service => service.close())]).then(results => { const errors = results.filter(r => r.status === 'rejected').map(r => r.reason); if (errors.length) throw new AggregateError(errors, 'Coordinator resources require reconciliation'); finish(); }).catch(error => { closing = null; throw error; });
        return closing;
      }
      finish();
    } };
  } catch (error) { core?.close?.(); legacy?.close(); gates?.close(); models?.close(); store.close(); throw error; }
}
