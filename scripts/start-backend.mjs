/* global process, console */
import { spawn } from 'node:child_process';

/**
 * Supervises the AskRepo API server and BullMQ worker inside a single
 * container for free-tier single-service deployments (e.g. Koyeb).
 */
const children = [
  spawn(process.execPath, ['/app/api/dist/index.js'], {
    cwd: '/app/api',
    stdio: 'inherit',
  }),
  spawn(process.execPath, ['/app/worker/dist/index.js'], {
    cwd: '/app/worker',
    stdio: 'inherit',
  }),
];

let shuttingDown = false;

function shutdown(signal, code = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill(signal);
    }
  }
  process.exitCode = code;
}

for (const child of children) {
  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(
        `[backend] child exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
      );
      shutdown('SIGTERM', code && code !== 0 ? code : 1);
    }
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('SIGINT', () => shutdown('SIGINT', 0));
