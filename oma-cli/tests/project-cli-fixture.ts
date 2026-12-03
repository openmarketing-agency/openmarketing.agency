import { main } from '../src/cli';

// These command tests exercise config and locks in a temporary project rather
// than the system installation. Filesystem trust/selection is tested separately.
try { await main(process.argv.slice(2), { projectDirectory: () => process.cwd() }); }
catch (error) { console.error(`oma: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
