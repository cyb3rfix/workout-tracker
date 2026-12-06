import compression from 'compression';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { prisma } from './db.js';
import { isLoopback } from './lib/network.js';
import { authenticate, sameOriginGuard } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { iconsRouter } from './routes/icons.js';
import { profileRouter } from './routes/profile.js';
import { syncRouter } from './routes/sync.js';
import { userRouter } from './routes/user.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Trusting X-Forwarded-For without a proxy would let any client spoof its IP (and dodge rate limits).
  app.set('trust proxy', config.trustProxy);
  // HTTPS-only headers would break plain-HTTP access, so they go only on requests that arrived over HTTPS
  // (through Caddy). The internal http://localhost:<port> keeps working on the server computer itself.
  const headers = (https: boolean) =>
    helmet({
      contentSecurityPolicy: { directives: { upgradeInsecureRequests: https ? [] : null } },
      // HSTS never: browsers ignore it for IP addresses, and on "localhost" it would stick to every port,
      // breaking http://localhost:5173 (development) for a year.
      strictTransportSecurity: false,
      // Browsers ignore (and log an error for) COOP on plain-HTTP origins such as http://192.168.x.x.
      crossOriginOpenerPolicy: https,
    });
  const httpsHeaders = headers(true);
  const httpHeaders = headers(false);
  app.use((req, res, next) => (config.secureCookies && req.secure ? httpsHeaders : httpHeaders)(req, res, next));
  app.use(compression());

  const api = express.Router();
  api.get('/health', async (req, res) => {
    let db = true;
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      db = false;
    }
    // The process id lets the local stop script confirm it is stopping this app; never shown to remote clients.
    // Behind Caddy every connection comes from loopback, so the forwarded client address must be local too.
    const local = isLoopback(req.socket.remoteAddress) && isLoopback(req.ip);
    res.status(db ? 200 : 503).json({ ok: db, app: 'daily-workout-tracker', db: db ? 'ok' : 'unavailable', ...(local ? { pid: process.pid } : {}) });
  });
  // A sync push carries up to 50 queued operations; everything else stays small. The first parser that
  // reads a body marks it parsed, so the general limit below does not apply to /sync.
  api.use('/sync', express.json({ limit: '128kb' }));
  // An icon upload carries the image (at most 128 KB) as base64.
  api.use('/admin/icons', express.json({ limit: '200kb' }));
  api.use(express.json({ limit: '20kb' }));
  api.use(cookieParser());
  api.use(apiLimiter);
  api.use(sameOriginGuard);
  api.use(authenticate);
  api.use('/auth', authRouter);
  api.use('/profile', profileRouter);
  api.use('/admin', adminRouter);
  api.use('/icons', iconsRouter);
  api.use('/sync', syncRouter);
  api.use('/', userRouter);
  api.use(notFoundHandler);
  api.use(errorHandler);
  app.use('/api', api);

  // In production the server also serves the built React app.
  const clientDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(
      express.static(clientDist, {
        index: false,
        maxAge: '1h',
        setHeaders: (res, file) => {
          const name = path.basename(file);
          // The service worker, the page and the manifest must be revalidated on every load, or a
          // browser could keep running an old version (and an old precache list) for hours.
          if (name === 'sw.js' || name.endsWith('.html') || name.endsWith('.webmanifest')) res.setHeader('Cache-Control', 'no-cache');
          // Built files carry a content hash in their name: a new build never reuses one.
          else if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }
  return app;
}
