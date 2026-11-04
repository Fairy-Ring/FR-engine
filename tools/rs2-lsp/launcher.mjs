import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'tsx/esm/api';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
register({ tsconfig: path.join(engine, 'tsconfig.json') });
// Runtime registration must precede loading TypeScript and engine package-import aliases.
await import('./server.ts');
