// --- Environment Setup ---
import * as dotenv from "dotenv";
dotenv.config();

// Validate environment variables early (before other imports that may use them)
import validateEnvironment from '@/config/envValidation';
validateEnvironment();

// --- Core Imports ---
import fs from 'fs';
import express from "express";
import client from 'prom-client';
import { Channel, PredictionAutomationRun } from "@/db";
import { Op } from 'sequelize';
import session from 'express-session';
import { sessionConfig } from '@/config/session.config';
import logger from "@/util/logger";
import { redactUrl } from "@/util/logRedaction";
import path from "path";
import { trackRequest, loadAnalytics } from "@/util/webAnalytics";
import { trackIGNVisit } from "@/util/ignStats";
import { lazyCsrfProtection } from "@/middleware/csrf.middleware";
import { startCacheUpdater } from "@/jobs/cacheUpdater";  

import { blockSuspiciousRequests, rateLimitByIP } from "@/middleware/security";
import { trackProbes } from '@/services/probeTracker.service';
import { platformStatsPersistence } from '@/services/platformStatsPersistence.service';
import { platformCommandStats } from '@/services/platformCommandStats.service';

// Import all routes
import routes from './routes';

// Provide a small global type for health state used by the health endpoint
declare global {
  var __healthState: {
    dbDown?: boolean;
    dbDownSince?: number;
    dbRecoveredAt?: number;
  } | undefined;
}

// --- Metrics Setup ---
// Collect default Prometheus metrics
const collectDefaultMetrics = client.collectDefaultMetrics;
collectDefaultMetrics();

// Custom metric: count Twitch bot commands
export const commandCounter = new client.Counter({
  name: 'twitchbot_command_total',
  help: 'Total number of commands received',
  labelNames: ['command']
});

// --- Stats Tracking ---
const statsFilePath = path.join(process.cwd(), "stats.json");
let commandsProcessed = 0;
let apiRequests = 0;
let commandsProcessedSinceStartup = 0;
let apiRequestsSinceStartup = 0;

// Load commandsProcessed from stats.json on startup
try {
  const statsRaw = fs.readFileSync(statsFilePath, "utf8");
  const stats = JSON.parse(statsRaw);
  if (typeof stats.commandsProcessed === "number") {
    commandsProcessed = stats.commandsProcessed;
  }
  if (typeof stats.apiRequests === "number") {
    apiRequests = stats.apiRequests;
  }
} catch (err) {
  commandsProcessed = 0;
}

// Increment commandsProcessed
export function incrementCommandsProcessed() {
  commandsProcessed++;
  commandsProcessedSinceStartup++;
}

// Get current commandsProcessed value
export function getCommandsProcessed() {
  return commandsProcessed;
}

export function incrementApiRequests() {
  apiRequests++;
  apiRequestsSinceStartup++;
}

export function getApiRequests() {
  return apiRequests;
}

// Track server start time for uptime calculation
const serverStartTime = Date.now();

// Prefer the durable daily snapshot when it is newer than the runtime file.
// Deltas recorded before hydration are retained even if the file is stale.
void platformStatsPersistence.loadLifetimeCounters()
  .then((counters) => {
    if (!counters) return;
    commandsProcessed = Math.max(commandsProcessed, counters.commandsProcessed + commandsProcessedSinceStartup);
    apiRequests = Math.max(apiRequests, counters.apiRequests + apiRequestsSinceStartup);
  })
  .catch((error) => logger.warn('[platform-stats] unable to hydrate lifetime counters', { error }));

// --- Stats Export Helper ---
// Writes current stats to stats.json
async function exportStatsToJson() {
  try {
    const [userCount, predictionsCreated, recordedCommands] = await Promise.all([
      Channel.count(),
      PredictionAutomationRun.count({ where: { twitch_prediction_id: { [Op.not]: null } } }),
      // Same durable source as /api/embark-stats so every public number agrees.
      platformCommandStats.getCommandsProcessed().catch(() => null),
    ]);
    if (recordedCommands !== null) commandsProcessed = recordedCommands;
    const uptime = Math.floor((Date.now() - serverStartTime) / 1000);
    const stats = {
      userCount,
      commandsProcessed,
      apiRequests,
      uptime
    };
    fs.writeFile(statsFilePath, JSON.stringify(stats, null, 2), err => {
      if (err) logger.error("Failed to write stats.json:", err);
      //hide this log
      //else logger.info("Exported stats.json");
    });
    await platformStatsPersistence.saveDailySnapshot({
      streamers: userCount,
      commandsProcessed,
      predictionsCreated,
      apiRequests,
    });
  } catch (error) {
    logger.error('[platform-stats] unable to persist platform totals', { error });
  }
}

// --- React SPA serving (production) ---
// When SERVE_REACT=true the Express server serves the built frontend-react SPA
// for page navigations, while all API/auth/overlay/data endpoints keep being
// handled by the routers. These prefixes stay backend-owned (everything else is
// treated as a client-side route and falls back to the SPA's index.html).
const REACT_BACKEND_PREFIXES = [
  '/api', '/admin/api', '/admin/login', '/admin/logout',
  '/login', '/reauth', '/callback', '/logout',
  '/health', '/metrics', '/internal', '/overlays',
  '/drops.json', '/privacy.md', '/terms.md', '/sitemap.xml', '/robots.txt',
  '/stats.json', '/force-stats', '/users', '/uploads', '/docs-markdown',
  '/statistics/login', '/botmetrics/login', '/analytics-dashboard', '/test-api', '/analyst',
];

// Vite puts a content hash in these names, so a changed file always has a new URL.
const HASHED_ASSET = /[\\/]assets[\\/][^\\/]+-[\w-]{8}\.(?:js|css|woff2?|png|svg|jpg|webp)$/;

function isReactBackendPath(p: string): boolean {
  return REACT_BACKEND_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

function reactSpaFallback(distDir: string) {
  const indexHtml = path.join(distDir, 'index.html');
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (isReactBackendPath(req.path)) return next();
    // Requests for real files (e.g. *.js, *.css, *.png) fall through to static/404.
    const lastSegment = req.path.split('/').pop() || '';
    if (lastSegment.includes('.') && !lastSegment.endsWith('.html')) return next();
    res.sendFile(indexHtml);
  };
}

// --- Express Server Setup ---
export const setupServer = () => {
  // Path to frontend assets and templates
  const viewsPath = path.join(process.cwd(), "frontend", "views");
  const publicPath = path.join(process.cwd(), "frontend", "public");
  
  logger.info("Serving views from:", viewsPath);
  logger.info("Serving public from:", publicPath);


  const app = express();

  // --- Middleware Setup ---
  app.set("trust proxy", 1); // Trust reverse proxy headers
  app.set("view engine", "ejs"); // Use EJS for rendering views
  app.set("views", viewsPath);

  // Security middleware (before logging to reduce spam). Probe tracking runs
  // first so requests blocked below are still counted (watch-only).
  app.use(trackProbes);
  app.use(blockSuspiciousRequests);
  app.use(rateLimitByIP);

  // Request logging (query secrets redacted)
  app.use((req, res, next) => {
    // Filter out static assets, health checks, and noisy paths
    const skipLog = 
      req.url.startsWith('/assets') || 
      req.url.startsWith('/static') || 
      req.url.startsWith('/health') ||
      req.url.startsWith('/api/overlay/config/') ||
      /\.(css|js|jpg|png|ico|svg|woff|woff2|ttf)$/.test(req.url);

    if (!skipLog) {
      const polled = req.path === '/admin/api/performance' || req.path === '/admin/api/logs';
      logger[polled ? 'debug' : 'info'](`[REQ] ${req.method} ${redactUrl(req.url)}`);
    }
    next();
  });

  // Developer API requests are counted in memory and persisted with the existing
  // one-minute stats export, avoiding a database write for every API call.
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/v1/') && req.method !== 'OPTIONS') {
      res.once('finish', incrementApiRequests);
    }
    next();
  });

  // Analytics
  loadAnalytics();
  //block it from tracking admin routes
  app.use((req, res, next) => {
    if (req.path.startsWith("/admin")) {
      return next();
    }
    trackRequest(req, res, next);
    trackIGNVisit(req); // Background tracking for IGN experiment
  });

  // Parse JSON and URL-encoded bodies for all routes
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  // Serve static files from frontend directory
  app.use(express.static(publicPath));

  // --- React SPA (production) ---
  // Serve the built SPA's hashed assets + fall back to index.html for client
  // routes. Placed before session/CSRF so static page serving stays cheap; all
  // backend endpoints below are untouched. Toggle with SERVE_REACT=true.
  const serveReact = process.env.SERVE_REACT === 'true';
  if (serveReact) {
    const reactDist = path.join(process.cwd(), 'frontend-react', 'dist');
    logger.info('Serving React SPA from:', reactDist);
    app.use(
      express.static(reactDist, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (HASHED_ASSET.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    app.use(reactSpaFallback(reactDist));
  }

  // Session middleware
  app.use(session(sessionConfig));

  // --- CSRF Protection ---
  // Apply CSRF protection to all routes. 
  // We exclude public API tokens if necessary, but here we'll use a standard implementation.
  app.use((req, res, next) => {
    // Skip CSRF for health check, public overlay data (token-based), and admin API routes
    if (req.path === '/health' || req.path.startsWith('/api/overlay/data/') || req.path.startsWith('/api/overlay/config/') || req.path.startsWith('/admin/db')) {
      return next();
    }
    lazyCsrfProtection(req, res, next);
  });

  app.use((req, res, next) => {
    // A getter, so only views that render the token create one.
    if (req.csrfToken) {
      Object.defineProperty(res.locals, 'csrfToken', {
        enumerable: true,
        configurable: true,
        get: () => req.csrfToken(),
      });
    }
    next();
  });

  // --- Mount All Routes ---
  app.use(routes);


  // Global Error Handler
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err.code === 'EBADCSRFTOKEN') {
      logger.warn(`CSRF Error: ${err.message} [${req.method} ${req.url}]`);
      res.status(403).json({ error: "Invalid CSRF token" });
      return;
    }

    logger.error(err.message || "Unknown Error", { stack: err.stack });
    if (res.headersSent) {
      next(err);
      return;
    }
    res.status(500).json({ error: "Internal Server Error" });
  });

  // Export stats to JSON periodically
  void exportStatsToJson();
  setInterval(exportStatsToJson, 60000); // Every minute

  // Return configured Express app
  return app;
};
