/** Public, read-only cheater list. Writes live in routes/admin/cheaters.routes.ts. */
import { Router } from 'express';
import { CheaterError, getCheaterTimeline, listPublicCheaters } from '@/services/cheaters.service';
import logger from '@/util/logger';

const router = Router();

router.get('/api/cheaters', async (_req, res) => {
    try {
        res.json(await listPublicCheaters());
    } catch (error) {
        logger.error('[Cheaters] Failed to load the list:', error);
        res.status(500).json({ error: 'Failed to load the cheater list' });
    }
});

router.get('/api/cheaters/:id/timeline', async (req, res) => {
    try {
        const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : 0;
        res.json({ items: await getCheaterTimeline(id) });
    } catch (error) {
        if (error instanceof CheaterError) {
            res.status(error.status).json({ error: error.message });
            return;
        }
        logger.error('[Cheaters] Failed to load a timeline:', error);
        res.status(500).json({ error: 'Failed to load the timeline' });
    }
});

export default router;
