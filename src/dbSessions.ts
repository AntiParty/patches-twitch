import { Sequelize } from 'sequelize';
import path from 'path';
import fs from 'fs';
import logger from '@/util/logger';

// Ensure data directory exists
const dataDir = path.resolve(__dirname, '../data');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

// Create Sequelize instance for sessions database
const sequelizeSessions = new Sequelize({
    dialect: 'sqlite',
    storage: path.resolve(dataDir, 'sessions.sqlite'),
    logging: false, // Set to console.log to see SQL queries
    pool: {
        max: 5,
        min: 0,
        acquire: 30000,
        idle: 10000
    },
    retry: {
        max: 3
    }
});

// Initialize database connection
export const dbSessionsReady = sequelizeSessions.authenticate()
    .then(async () => {
        // Same settings as the other databases. NORMAL skips the fsync per write; a power
        // cut can lose the last few session writes but not damage the file. Sessions work
        // without these, so a failure here must not stop the server.
        try {
            await sequelizeSessions.query('PRAGMA busy_timeout=5000;');
            await sequelizeSessions.query('PRAGMA journal_mode=WAL;');
            await sequelizeSessions.query('PRAGMA synchronous=NORMAL;');
        } catch (err) {
            logger.warn('[dbSessions] Could not apply the WAL settings:', err);
        }
        logger.info('[dbSessions] Session database connection established');
        return sequelizeSessions.sync(); // Sync tables
    })
    .then(() => {
        logger.info('[dbSessions] Session tables synced');
    })
    .catch(err => {
        logger.error('[dbSessions] Failed to initialize session database:', err);
        throw err;
    });
export { sequelizeSessions };