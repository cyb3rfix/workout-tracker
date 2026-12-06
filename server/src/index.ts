import fs from 'node:fs';
import type { Socket } from 'node:net';
import path from 'node:path';
import { createApp } from './app.js';
import { config } from './config.js';
import { prisma } from './db.js';
import { isPrivateAddress, lanAddresses } from './lib/network.js';

const app = createApp();
const server = app.listen(config.port, config.host, () => {
  console.log(`[${new Date().toISOString()}] Daily Workout Tracker listening on ${config.host}:${config.port} (pid ${process.pid})`);
  console.log(`  Local:   http://localhost:${config.port}`);
  if (config.host === '0.0.0.0') {
    for (const a of lanAddresses()) console.log(`  Network: http://${a.address}:${config.port}  (${a.interface}${a.virtual ? ', virtual adapter' : ''})`);
  } else if (config.host === '127.0.0.1') {
    console.log('  Internal only: other devices reach the app over HTTPS through Caddy (docs/en/https.md).');
  }
  if (config.lanOnly) console.log('  LAN-only mode: connections from public IP addresses are refused.');
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') console.error(`Port ${config.port} is already in use by another program. Change the port or stop that program.`);
  else console.error('Server failed to start:', err);
  process.exit(1);
});

// LAN-only: drop connections from public addresses before any HTTP is spoken.
// Uses the real socket address, which a client cannot spoof (unlike X-Forwarded-For).
const refused = new Set<string>();
function guard(socket: Socket) {
  if (!config.lanOnly || isPrivateAddress(socket.remoteAddress)) return;
  const addr = socket.remoteAddress ?? 'unknown';
  if (!refused.has(addr) && refused.size < 1000) {
    refused.add(addr);
    console.warn(`[${new Date().toISOString()}] Refused connection from non-local address ${addr}`);
  }
  socket.destroy();
}
server.on('connection', guard);

let stopping = false;
async function shutdown(reason: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[${new Date().toISOString()}] Shutting down (${reason})`);
  const force = setTimeout(() => process.exit(0), 5000);
  force.unref();
  server.close();
  server.closeAllConnections();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

// The stop script asks for a clean shutdown by writing our pid into run/stop.request.
// (Windows has no SIGTERM for detached processes, so a file is the portable way to do this.)
if (config.runDir) {
  const stopFile = path.join(config.runDir, 'stop.request');
  setInterval(() => {
    try {
      if (fs.readFileSync(stopFile, 'utf8').trim() === String(process.pid)) {
        fs.rmSync(stopFile, { force: true });
        void shutdown('stop requested');
      }
    } catch {
      /* no request */
    }
  }, 500).unref();
}
