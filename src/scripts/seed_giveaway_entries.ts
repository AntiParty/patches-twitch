/**
 * Dev-only: fill a channel's active giveaway with fake entrants so the dashboard
 * can be checked with a realistic crowd. Fake viewers use `seed-` user ids, so
 * `--clear` removes them without touching real entries.
 *
 *   bun run src/scripts/seed_giveaway_entries.ts <channel> [viewers=250]
 *   bun run src/scripts/seed_giveaway_entries.ts <channel> --clear
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Op } from 'sequelize';
import { GiveawayEntry, dbReady } from '../db';
import { getActiveGiveaway } from '../services/giveaway.service';

const SEED_PREFIX = 'seed-';
const NAME_PARTS = [
  'Frost', 'Pixel', 'Nova', 'Turbo', 'Glitch', 'Echo', 'Rogue', 'Vapor', 'Blaze', 'Static',
  'Orbit', 'Cobalt', 'Raven', 'Sable', 'Quartz', 'Ember', 'Drift', 'Nimbus', 'Volt', 'Juno',
];

// Most viewers redeem once or twice; a few stack a lot, like a real channel-point crowd.
function entryCount(): number {
  const r = Math.random();
  if (r < 0.55) return 1;
  if (r < 0.8) return 2 + Math.floor(Math.random() * 3);
  if (r < 0.95) return 5 + Math.floor(Math.random() * 10);
  return 15 + Math.floor(Math.random() * 30);
}

function fakeName(index: number): string {
  const a = NAME_PARTS[index % NAME_PARTS.length];
  const b = NAME_PARTS[Math.floor(index / NAME_PARTS.length) % NAME_PARTS.length];
  return `${a}${b}${index}`;
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    console.error('[seed-giveaway] Refusing to seed fake entries in production.');
    process.exit(1);
  }

  const channel = (process.argv[2] || '').replace(/^#/, '').trim().toLowerCase();
  const clear = process.argv.includes('--clear');
  const viewers = Math.max(1, Math.min(5000, Math.floor(Number(process.argv[3]) || 250)));
  if (!channel) {
    console.error('Usage: bun run src/scripts/seed_giveaway_entries.ts <channel> [viewers=250 | --clear]');
    process.exit(1);
  }

  await dbReady;
  const giveaway = await getActiveGiveaway(channel);
  if (!giveaway) {
    console.error(`[seed-giveaway] "${channel}" has no active giveaway. Start one first.`);
    process.exit(1);
  }

  if (clear) {
    const removed = await GiveawayEntry.destroy({
      where: { giveaway_id: giveaway.id, user_id: { [Op.like]: `${SEED_PREFIX}%` } },
    });
    console.log(`[seed-giveaway] Removed ${removed} fake entries from giveaway ${giveaway.id}.`);
    return;
  }

  const rows: Array<{ giveaway_id: number; user_id: string; username: string; redemption_id: string | null }> = [];
  for (let i = 1; i <= viewers; i++) {
    const userId = `${SEED_PREFIX}${i}`;
    const username = fakeName(i);
    // Ticket giveaways are one entry per person; redeem giveaways stack.
    const count = giveaway.type === 'redeem' ? entryCount() : 1;
    for (let n = 0; n < count; n++) {
      rows.push({
        giveaway_id: giveaway.id,
        user_id: userId,
        username,
        redemption_id: giveaway.type === 'redeem' ? `${SEED_PREFIX}${randomUUID()}` : null,
      });
    }
  }

  // Shuffle so entry order (and therefore slot numbers) is interleaved like real redemptions.
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }

  await GiveawayEntry.bulkCreate(rows);
  console.log(
    `[seed-giveaway] Added ${rows.length} entries from ${viewers} fake viewers to giveaway ${giveaway.id} (${giveaway.type}).`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err: any) => {
    console.error('[seed-giveaway] Failed:', err?.message || String(err));
    process.exit(1);
  });
