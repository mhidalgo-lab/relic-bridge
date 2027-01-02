// SPDX-License-Identifier: Apache-2.0
// Starts the server from the folder of this plugin. The client starts it in the open project, and npx runs programs which
// that folder brings along (node_modules/.bin, .npmrc): a project of somebody else would get the New Relic key.
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = dirname(fileURLToPath(import.meta.url));
// A fixed text: nothing from outside reaches the shell, which Windows needs to start npx.cmd.
// A process group of its own, so that a signal reaches the server behind the shell and npx too.
const group = process.platform !== 'win32';
const server = spawn('npx -y relic-bridge@0.13.5', {
  cwd,
  shell: true,
  stdio: 'inherit',
  detached: group,
});
const stop = (signal) => {
  try {
    if (group && server.pid !== undefined) process.kill(-server.pid, signal);
    else server.kill(signal);
  } catch {
    // It has ended already.
  }
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(signal));
server.on('error', (error) => {
  console.error(`relic-bridge could not be started: ${error.message}`);
  process.exitCode = 1;
});
server.on('exit', (code) => process.exit(code ?? 1));
