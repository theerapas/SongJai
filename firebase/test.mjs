// Starts the local emulators, runs the web's Firebase tests, then stops the emulators.
// Uses a "demo-" project, so nothing reaches a real Firebase project.
import { spawnSync } from 'node:child_process';

const tools = 'node_modules/firebase-tools/lib/bin/firebase.js';
const tests = 'npm --prefix ../web test -- tools/firebase --no-file-parallelism';
const run = spawnSync(process.execPath, [tools, 'emulators:exec', '--only', 'auth,database', '--project', 'demo-songjai', tests], {
  cwd: import.meta.dirname, stdio: 'inherit',
  // These stop the tools' news and update checks.
  env: { ...process.env, CI: '1', NO_UPDATE_NOTIFIER: '1' },
});
process.exit(run.status ?? 1);
