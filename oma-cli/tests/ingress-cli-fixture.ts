import { main } from '../src/cli';

// Only the native manifest admission is synthetic. The CLI, config, catalog
// and filesystem locks are real, with no Docker or privileged file writes.
try { await main(process.argv.slice(2), { hasNativeStack: () => true, projectDirectory: () => process.cwd() }); }
catch (error) { console.error(`oma: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }