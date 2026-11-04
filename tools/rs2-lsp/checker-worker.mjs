import path from 'node:path';
import { workerData, parentPort } from 'node:worker_threads';
import { register } from 'tsx/esm/api';

register({ tsconfig: path.join(workerData.engineDir, 'tsconfig.json') });
// Compiler output must never reach the LSP transport, even for an unexpected compiler log.
console.log = (...args) => console.error(...args);
// The runtime-selected engine's TypeScript aliases need registration before this import.
const { createCompilerSession } = await import('./compiler.ts');
const { session, backend } = await createCompilerSession(workerData.contentRoot, workerData.engineDir);
parentPort.postMessage({ ready: true, backend });
parentPort.on('message', ({ id, changed }) => {
    try {
        parentPort.postMessage({ id, diagnostics: session.check(changed) });
    } catch (error) {
        parentPort.postMessage({ id, error: error instanceof Error ? error.stack : String(error) });
    }
});
