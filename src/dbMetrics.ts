import { Sequelize, DataTypes, Model, Op } from "sequelize";
import path from "path";
import logger from "@/util/logger"; // Logging utility
import fs from "fs";
import os from "os";

const dataDir = path.resolve(__dirname, "../data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

export const sequelizeMetrics = new Sequelize({
  dialect: "sqlite",
  // Tests get a throwaway file per run so they never touch real data.
  storage: process.env.METRICS_DB ?? (process.env.NODE_ENV === "test"
    ? path.join(os.tmpdir(), `patches-test-metrics-${process.pid}.sqlite`)
    : path.resolve(__dirname, "../data/metrics.sqlite")),
  logging: false,
  pool: {
    max: 5,
    min: 0,
    acquire: 30000,
    idle: 10000,
  },
  retry: {
    max: 3,
    match: [/SQLITE_BUSY/, /database is locked/],
  },
});

// Performance metric model (time-series)
export class PerformanceMetric extends Model {}
PerformanceMetric.init(
  {
    timestamp: { type: DataTypes.DATE, allowNull: false },
    cpuUsage: { type: DataTypes.FLOAT, allowNull: false },
    loadAvg: { type: DataTypes.TEXT, allowNull: true }, // JSON array
    memoryTotal: { type: DataTypes.BIGINT, allowNull: true },
    memoryUsed: { type: DataTypes.BIGINT, allowNull: true },
    heapUsed: { type: DataTypes.BIGINT, allowNull: true },
    heapTotal: { type: DataTypes.BIGINT, allowNull: true },
    botLatencyMs: { type: DataTypes.FLOAT, allowNull: true },
    connectedChannels: { type: DataTypes.INTEGER, allowNull: true },
    extra: { type: DataTypes.TEXT, allowNull: true }, // JSON blob for future use
  },
  {
    sequelize: sequelizeMetrics,
    modelName: "PerformanceMetric",
    tableName: "PerformanceMetrics",
    timestamps: false,
  }
);

/**
 * db for storing requests metrics
 * store: endpoint, method, responsetime, statusCode, RequestCount
 */
export class RequestMetric extends Model {}
RequestMetric.init(
  {
    timestamp: { type: DataTypes.DATE, allowNull: false },
    endpoint: { type: DataTypes.STRING, allowNull: false },
    method: { type: DataTypes.STRING, allowNull: false },
    responseTimeMs: { type: DataTypes.FLOAT, allowNull: false },
    statusCode: { type: DataTypes.INTEGER, allowNull: false },
    ip: { type: DataTypes.STRING, allowNull: true },
    userAgent: { type: DataTypes.STRING, allowNull: true },
    referer: { type: DataTypes.STRING, allowNull: true },
  },
  {
    sequelize: sequelizeMetrics,
    modelName: "RequestMetric",
    tableName: "RequestMetrics",
    timestamps: false,
    indexes: [
      { fields: ["timestamp"] }
    ]
  }
);

// Sync DB
export class AnalyticsDay extends Model {}
AnalyticsDay.init(
  {
    day: { type: DataTypes.STRING, primaryKey: true },
    totalRequests: { type: DataTypes.INTEGER, defaultValue: 0 },
    perRoute: { type: DataTypes.TEXT, allowNull: true },
    uniqueVisitors: { type: DataTypes.INTEGER, defaultValue: 0 },
    avgResponseTimeMs: { type: DataTypes.FLOAT, defaultValue: 0 },
    p95ResponseTimeMs: { type: DataTypes.FLOAT, defaultValue: 0 },
    statusCodes: { type: DataTypes.TEXT, allowNull: true },
    userAgents: { type: DataTypes.TEXT, allowNull: true },
    referrers: { type: DataTypes.TEXT, allowNull: true },
    rawUniqueIps: { type: DataTypes.TEXT, allowNull: true }, // Store raw IPs to re-hydrate Sets if needed
  },
  {
    sequelize: sequelizeMetrics,
    modelName: "AnalyticsDay",
    tableName: "AnalyticsDays",
    timestamps: false,
  }
);

/**
 * Durable platform totals, retained as one updatable row per UTC day.
 * Unlike request-level analytics, these rows are never cleaned up.
 */
export class PlatformStatsSnapshot extends Model {}
PlatformStatsSnapshot.init(
  {
    day: { type: DataTypes.STRING(10), primaryKey: true },
    capturedAt: { type: DataTypes.DATE, allowNull: false },
    streamers: { type: DataTypes.INTEGER, allowNull: false },
    commandsProcessed: { type: DataTypes.BIGINT, allowNull: false },
    predictionsCreated: { type: DataTypes.INTEGER, allowNull: false },
    apiRequests: { type: DataTypes.BIGINT, allowNull: false },
  },
  {
    sequelize: sequelizeMetrics,
    modelName: 'PlatformStatsSnapshot',
    tableName: 'PlatformStatsSnapshots',
    timestamps: false,
  },
);
/**
 * One row per `!rank` leaderboard lookup. Lets us say how many viewer requests
 * went unanswered because the player was not on the leaderboard we can read.
 */
export class LookupOutcome extends Model {}
LookupOutcome.init(
  {
    timestamp: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    channel: { type: DataTypes.STRING, allowNull: false },
    outcome: { type: DataTypes.STRING(16), allowNull: false },
    query: { type: DataTypes.STRING(50), allowNull: true },
  },
  {
    sequelize: sequelizeMetrics,
    modelName: 'LookupOutcome',
    tableName: 'LookupOutcomes',
    timestamps: false,
    indexes: [{ fields: ['timestamp'] }],
  },
);

// IGN Visit model for the YouTube/IGN experiment
export class IGNVisit extends Model {}
IGNVisit.init(
  {
    timestamp: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    ip: { type: DataTypes.STRING, allowNull: true },
    userAgent: { type: DataTypes.STRING, allowNull: true },
    referer: { type: DataTypes.STRING, allowNull: true },
    path: { type: DataTypes.STRING, allowNull: false },
    isLive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    streamId: { type: DataTypes.STRING, allowNull: true },
    streamTitle: { type: DataTypes.STRING, allowNull: true },
  },
  {
    sequelize: sequelizeMetrics,
    modelName: "IGNVisit",
    tableName: "IGNVisits",
    timestamps: false,
    indexes: [
      { fields: ["timestamp"] }
    ]
  }
);

// Referral model - Track traffic sources
export class Referral extends Model {
  declare source: string;
  declare timestamp: Date;
}

Referral.init(
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    source: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    timestamp: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    sequelize: sequelizeMetrics,
    modelName: "Referral",
    tableName: "Referrals",
    timestamps: false,
    indexes: [
      { fields: ["source"] },
      { fields: ["timestamp"] }
    ]
  }
);

export class OperationalEvent extends Model {}
OperationalEvent.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    type: { type: DataTypes.STRING(64), allowNull: false },
    severity: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "info" },
    channel: { type: DataTypes.STRING(100), allowNull: true },
    durationMs: { type: DataTypes.INTEGER, allowNull: true },
    attemptCount: { type: DataTypes.INTEGER, allowNull: true },
    reasonCode: { type: DataTypes.STRING(80), allowNull: true },
    outcome: { type: DataTypes.STRING(24), allowNull: true },
    timestamp: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    sequelize: sequelizeMetrics,
    modelName: "OperationalEvent",
    tableName: "OperationalEvents",
    timestamps: false,
    indexes: [
      { fields: ["timestamp"] },
      { fields: ["type", "timestamp"] },
      { fields: ["channel", "timestamp"] },
    ],
  }
);

export class AdminAuditEvent extends Model {}
AdminAuditEvent.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    actor: { type: DataTypes.STRING(100), allowNull: false },
    actorRole: { type: DataTypes.STRING(32), allowNull: false },
    action: { type: DataTypes.STRING(64), allowNull: false },
    target: { type: DataTypes.STRING(255), allowNull: true },
    outcome: { type: DataTypes.STRING(24), allowNull: false },
    timestamp: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    sequelize: sequelizeMetrics,
    modelName: "AdminAuditEvent",
    tableName: "AdminAuditEvents",
    timestamps: false,
    indexes: [
      { fields: ["timestamp"] },
      { fields: ["actor", "timestamp"] },
      { fields: ["action", "timestamp"] },
    ],
  }
);

/**
 * Vulnerability-scanner probe rollups (see services/probeTracker.service.ts).
 * Written in batches once a minute, never per request. Sources are a keyed hash
 * plus a truncated IP for display; full IPs are never stored.
 */
export class ProbeDaily extends Model {}
ProbeDaily.init(
  {
    day: { type: DataTypes.STRING(10), primaryKey: true },
    category: { type: DataTypes.STRING(32), primaryKey: true },
    count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  },
  { sequelize: sequelizeMetrics, modelName: "ProbeDaily", tableName: "ProbeDaily", timestamps: false }
);

export class ProbeSourceDaily extends Model {}
ProbeSourceDaily.init(
  {
    day: { type: DataTypes.STRING(10), primaryKey: true },
    category: { type: DataTypes.STRING(32), primaryKey: true },
    sourceHash: { type: DataTypes.STRING(16), primaryKey: true },
    sourcePrefix: { type: DataTypes.STRING(48), allowNull: true },
    count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  },
  { sequelize: sequelizeMetrics, modelName: "ProbeSourceDaily", tableName: "ProbeSourceDaily", timestamps: false }
);

export class ProbePathDaily extends Model {}
ProbePathDaily.init(
  {
    day: { type: DataTypes.STRING(10), primaryKey: true },
    category: { type: DataTypes.STRING(32), primaryKey: true },
    path: { type: DataTypes.STRING(160), primaryKey: true },
    count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  },
  { sequelize: sequelizeMetrics, modelName: "ProbePathDaily", tableName: "ProbePathDaily", timestamps: false }
);

export class ProbeSample extends Model {}
ProbeSample.init(
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    timestamp: { type: DataTypes.DATE, allowNull: false },
    category: { type: DataTypes.STRING(32), allowNull: false },
    rule: { type: DataTypes.STRING(40), allowNull: false },
    method: { type: DataTypes.STRING(10), allowNull: false },
    url: { type: DataTypes.STRING(300), allowNull: false },
    statusCode: { type: DataTypes.INTEGER, allowNull: true },
    sourceHash: { type: DataTypes.STRING(16), allowNull: false },
    sourcePrefix: { type: DataTypes.STRING(48), allowNull: true },
    userAgent: { type: DataTypes.STRING(200), allowNull: true },
  },
  { sequelize: sequelizeMetrics, modelName: "ProbeSample", tableName: "ProbeSamples", timestamps: false }
);

export const metricsDbReady = sequelizeMetrics
  .sync()
  .then(async () => {
    // Enable WAL mode for better concurrent access
    try {
      await sequelizeMetrics.query("PRAGMA journal_mode=WAL;");
      await sequelizeMetrics.query("PRAGMA busy_timeout=5000;"); // 5 second timeout
      // Safe with WAL: a power cut can lose the last few metrics rows but not damage the file.
      await sequelizeMetrics.query("PRAGMA synchronous=NORMAL;");
      logger.info("[metrics-db] metrics DB ready (WAL mode enabled)");
    } catch (err) {
      logger.warn("[metrics-db] Could not enable WAL mode:", err);
      logger.info("[metrics-db] metrics DB ready (default mode)");
    }

    // Migration for IGNVisit isLive column
    try {
      const queryInterface = sequelizeMetrics.getQueryInterface();
      const tableInfo = await queryInterface.describeTable('IGNVisits').catch(() => null);
      if (tableInfo && !tableInfo.isLive) {
        logger.info("[metrics-db] Adding isLive column to IGNVisits...");
        await queryInterface.addColumn('IGNVisits', 'isLive', {
          type: DataTypes.BOOLEAN,
          allowNull: false,
          defaultValue: false
        });
      }
      if (tableInfo && !tableInfo.streamId) {
        logger.info("[metrics-db] Adding streamId column to IGNVisits...");
        await queryInterface.addColumn('IGNVisits', 'streamId', {
          type: DataTypes.STRING,
          allowNull: true
        });
      }
      if (tableInfo && !tableInfo.streamTitle) {
        logger.info("[metrics-db] Adding streamTitle column to IGNVisits...");
        await queryInterface.addColumn('IGNVisits', 'streamTitle', {
          type: DataTypes.STRING,
          allowNull: true
        });
      }
    } catch (err) {
      logger.error("[metrics-db] IGNVisits migration failed:", err);
    }
  })
  .then(() => {
    // Start periodic cleanup of old metrics (e.g., every 24 hours)
    const CLEANUP_INTERVAL = 24 * 60 * 60 * 1000;
    const cleanupTimer = setInterval(async () => {
      try {
        const sixtyDaysAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
        const deletedRequests = await RequestMetric.destroy({
          where: { timestamp: { [Op.lt]: sixtyDaysAgo } }
        });
        const deletedPerf = await PerformanceMetric.destroy({
          where: { timestamp: { [Op.lt]: thirtyDaysAgo } }
        });
        const deletedIGN = await IGNVisit.destroy({
          where: { timestamp: { [Op.lt]: sevenDaysAgo } }
        });
        // Probe detail rows: 30 days. Per-category daily totals: 1 year.
        const probeDetailCutoff = thirtyDaysAgo.toISOString().slice(0, 10);
        const probeTotalsCutoff = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        await ProbeSourceDaily.destroy({ where: { day: { [Op.lt]: probeDetailCutoff } } });
        await ProbePathDaily.destroy({ where: { day: { [Op.lt]: probeDetailCutoff } } });
        await ProbeSample.destroy({ where: { timestamp: { [Op.lt]: thirtyDaysAgo } } });
        await ProbeDaily.destroy({ where: { day: { [Op.lt]: probeTotalsCutoff } } });
        await LookupOutcome.destroy({ where: { timestamp: { [Op.lt]: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } } });
        if (deletedRequests > 0 || deletedPerf > 0 || deletedIGN > 0) {
          logger.info(`[metrics-db] Cleaned up ${deletedRequests} reqs (60d), ${deletedPerf} perf (30d), and ${deletedIGN} IGN logs (7d).`);
        }
      } catch (err) {
        logger.error("[metrics-db] Failed to clean up old metrics:", err);
      }
    }, CLEANUP_INTERVAL);
    cleanupTimer.unref();
  })
  .catch((err) => {
    logger.error("[metrics-db] failed to sync:", err);
    throw err;
  });
