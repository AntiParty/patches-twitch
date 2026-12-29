import { Router } from 'express';
import { requireAdminAPI } from '@/middleware/auth.middleware';
import { logAdminAction } from '@/util/adminLogger';
import logger from '@/util/logger';
import {
    CheaterError,
    addCheater,
    addCheaterClip,
    deleteCheaterClip,
    listAdminCheaters,
    lookupCheaterName,
    removeCheater,
    restoreCheater,
    updateCheater,
} from '@/services/cheaters.service';

// Admin-only: everything saved here is immediately public.
const router = Router();

function actorName(req: any) {
    return String(req.session?.username || req.session?.twitchUsername || 'unknown');
}

function audit(req: any, action: string, target: string) {
    return logAdminAction(actorName(req), req.session?.role || 'admin', action, { target, outcome: 'success' });
}

function parseId(value: string): number {
    if (!/^\d+$/.test(value)) throw new CheaterError(404, 'Not found');
    return Number(value);
}

function handle(run: (req: any, res: any) => Promise<unknown>) {
    return async (req: any, res: any) => {
        try {
            await run(req, res);
        } catch (error) {
            if (error instanceof CheaterError) {
                return res.status(error.status).json({ error: error.message, existingId: error.existingId });
            }
            logger.error('[Admin] Cheater list request failed:', error);
            res.status(500).json({ error: 'Cheater list request failed' });
        }
    };
}

router.get('/api/cheaters', requireAdminAPI, handle(async (_req, res) => {
    res.json({ cheaters: await listAdminCheaters() });
}));

router.get('/api/cheaters/lookup', requireAdminAPI, handle(async (req, res) => {
    res.json(await lookupCheaterName(req.query.name));
}));

router.post('/api/cheaters', requireAdminAPI, handle(async (req, res) => {
    const { restored, cheater } = await addCheater(req.body, actorName(req));
    await audit(req, restored ? 'CHEATER_RESTORED' : 'CHEATER_ADDED', cheater.name);
    res.status(201).json({ cheater });
}));

router.patch('/api/cheaters/:id', requireAdminAPI, handle(async (req, res) => {
    const cheater = await updateCheater(parseId(req.params.id), req.body);
    await audit(req, 'CHEATER_EDITED', cheater.name);
    res.json({ cheater });
}));

router.delete('/api/cheaters/:id', requireAdminAPI, handle(async (req, res) => {
    const name = await removeCheater(parseId(req.params.id));
    await audit(req, 'CHEATER_REMOVED', name);
    res.json({ success: true });
}));

router.post('/api/cheaters/:id/restore', requireAdminAPI, handle(async (req, res) => {
    const cheater = await restoreCheater(parseId(req.params.id));
    await audit(req, 'CHEATER_RESTORED', cheater.name);
    res.json({ cheater });
}));

router.post('/api/cheaters/:id/clips', requireAdminAPI, handle(async (req, res) => {
    const { name, clip } = await addCheaterClip(parseId(req.params.id), req.body, actorName(req));
    await audit(req, 'CHEATER_CLIP_ADDED', name);
    res.status(201).json({ clip });
}));

router.delete('/api/cheaters/:id/clips/:clipId', requireAdminAPI, handle(async (req, res) => {
    const name = await deleteCheaterClip(parseId(req.params.id), parseId(req.params.clipId));
    await audit(req, 'CHEATER_CLIP_REMOVED', name);
    res.json({ success: true });
}));

export default router;
