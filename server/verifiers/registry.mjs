import { digest, required, fail } from '../core/contracts.mjs';
export class VerifierRegistry {
  constructor() { this.definitions = new Map(); }
  register(definition) {
    required(definition.id, 'verifier id'); required(definition.version, 'verifier version');
    if (typeof definition.verify !== 'function' || typeof definition.supports !== 'function') fail('INVALID_VERIFIER');
    this.definitions.set(definition.id, Object.freeze({ ...definition })); return this;
  }
  get(id) { return this.definitions.get(id); }
  async fingerprint(id) {
    const d = this.get(id); if (!d) return null;
    return digest({ id: d.id, version: d.version, definition: d.fingerprint ? await d.fingerprint() : String(d.verify) });
  }
}
