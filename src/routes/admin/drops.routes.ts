import { Router } from 'express';
import fs from 'fs/promises';
import path from 'path';
import multer from 'multer';
import { requireStaffAPI } from '@/middleware/auth.middleware';
import { logAdminAction } from '@/util/adminLogger';
import logger from '@/util/logger';
import { normalizeDropsConfig } from '@/services/dropsConfig.service';
import { dropsImporter } from '@/services/dropsImport.service';

const router = Router();
const dropsPath = path.join(process.cwd(), 'frontend', 'public', 'drops.json');
const uploadDir = path.join(process.cwd(), 'frontend', 'public', 'uploads');
const allowedMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const allowedExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

const upload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, callback) => {
            fs.mkdir(uploadDir, { recursive: true })
                .then(() => callback(null, uploadDir))
                .catch((error) => callback(error as Error, uploadDir));
        },
        filename: (_req, file, callback) => {
            const extension = path.extname(file.originalname).toLowerCase();
            callback(null, `drop-${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`);
        },
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, callback) => {
        const extension = path.extname(file.originalname).toLowerCase();
        callback(null, allowedMimeTypes.has(file.mimetype) && allowedExtensions.has(extension));
    },
});

router.get('/api/drops', requireStaffAPI, async (_req: any, res: any) => {
    try {
        const raw = await fs.readFile(dropsPath, 'utf8');
        res.json(normalizeDropsConfig(JSON.parse(raw)));
    } catch (error: any) {
        if (error?.code === 'ENOENT') {
            return res.json({ lastUpdated: '', featuredImage: '', endsAt: '', drops: [] });
        }
        logger.error('[Drops] Failed to read configuration:', error);
        res.status(500).json({ error: 'Failed to read Drops configuration' });
    }
});

router.post('/api/drops', requireStaffAPI, async (req: any, res: any) => {
    try {
        const config = normalizeDropsConfig(req.body);
        await fs.writeFile(dropsPath, JSON.stringify(config, null, 2), 'utf8');
        // Saving a form loaded from the patch notes draft closes that draft.
        const draftId = typeof req.body?.draftId === 'string' ? req.body.draftId : '';
        const appliedDraft = draftId
            ? await dropsImporter.markApplied(draftId).catch((error) => {
                logger.warn('[Drops] Saved, but could not close the patch notes draft:', error);
                return false;
            })
            : false;
        await logAdminAction(
            req.session?.username || req.session?.twitchUsername || 'unknown',
            req.session?.role || 'Staff',
            'DROPS_UPDATED',
            { target: appliedDraft ? `drops (from patch notes ${draftId})` : 'drops', outcome: 'success' },
        );
        res.json({ success: true, config });
    } catch (error) {
        if (error instanceof Error && (
            error.message.startsWith('Invalid Drops configuration')
            || error.message.includes('no more than')
        )) {
            return res.status(400).json({ error: (error as Error).message });
        }
        logger.error('[Drops] Failed to save configuration:', error);
        res.status(500).json({ error: 'Failed to save Drops configuration' });
    }
});

router.get('/api/drops/draft', requireStaffAPI, async (_req: any, res: any) => {
    try {
        res.json({ draft: await dropsImporter.getDraft() });
    } catch (error) {
        logger.error('[Drops] Failed to read the patch notes draft:', error);
        res.status(500).json({ error: 'Failed to read the drops draft' });
    }
});

router.post('/api/drops/draft/check', requireStaffAPI, async (_req: any, res: any) => {
    try {
        const result = await dropsImporter.check();
        res.json({ result, draft: await dropsImporter.getDraft() });
    } catch (error) {
        logger.error('[Drops] Patch notes drops check failed:', error);
        res.status(502).json({ error: 'Could not check the patch notes for drops. Try again shortly.' });
    }
});

router.post('/api/drops/draft/dismiss', requireStaffAPI, async (req: any, res: any) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    if (!id) return res.status(400).json({ error: 'A draft id is required' });
    try {
        const dismissed = await dropsImporter.dismiss(id);
        if (!dismissed) return res.status(404).json({ error: 'That draft is no longer pending' });
        await logAdminAction(
            req.session?.username || req.session?.twitchUsername || 'unknown',
            req.session?.role || 'Staff',
            'DROPS_DRAFT_DISMISSED',
            { target: id, outcome: 'success' },
        );
        res.json({ success: true });
    } catch (error) {
        logger.error('[Drops] Failed to dismiss the patch notes draft:', error);
        res.status(500).json({ error: 'Failed to dismiss the drops draft' });
    }
});

router.post('/api/upload', requireStaffAPI, upload.single('image'), async (req: any, res: any) => {
    if (!req.file) return res.status(400).json({ error: 'A supported image is required' });
    const url = `/uploads/${req.file.filename}`;
    await logAdminAction(
        req.session?.username || req.session?.twitchUsername || 'unknown',
        req.session?.role || 'Staff',
        'DROPS_ASSET_UPLOADED',
        { target: req.file.filename, outcome: 'success' },
    );
    res.json({ success: true, url });
});

export default router;
