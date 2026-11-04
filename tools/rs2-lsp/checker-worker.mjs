import path from 'node:path';
import { workerData, parentPort } from 'node:worker_threads';
import { register } from 'tsx/esm/api';

// Each root has its own loader: imports in both engine sources and the newest symbol builder use this engine's aliases.
let loadingDialect = true;
try {
    register({ tsconfig: path.join(workerData.engineDir, 'tsconfig.json') });
    // Compiler output must never reach the LSP transport.
    console.log = (...args) => console.error(...args);
    // Static imports would run before the runtime-selected TypeScript loader is registered.
    const { loadDialect } = await import('./project.ts');
    const dialect = await loadDialect(workerData.engineDir);
    parentPort.postMessage({ dialect });
    loadingDialect = false;
    const { createCompilerSession, EngineCompatibilityError } = await import('./compiler.ts');
    const { session, backend } = await createCompilerSession(workerData.contentRoot, workerData.engineDir);
    parentPort.postMessage({ ready: true, backend });
    parentPort.on('message', ({ id, changed }) => {
        try {
            parentPort.postMessage({ id, diagnostics: session.check(changed) });
        } catch (error) {
            parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error), incompatibleEngine: error instanceof EngineCompatibilityError });
        }
    });
} catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    parentPort.postMessage({
        startupError: loadingDialect ? `Cannot load engine sources at ${workerData.engineDir}: ${message}` : message,
        incompatibleEngine: loadingDialect || error?.name === 'EngineCompatibilityError'
    });
    parentPort.close();
}
