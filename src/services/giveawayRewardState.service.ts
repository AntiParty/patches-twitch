/** Keeps a channel-point giveaway's Twitch reward in step with its status. */

/**
 * Removes the reward when a giveaway ends. Returns false, still listening for
 * redemptions, when Twitch did not delete it: viewers can still spend points.
 */
export async function endGiveawayReward(deps: {
  deleteReward: () => Promise<boolean>;
  unsubscribe: () => Promise<void>;
}): Promise<boolean> {
  if (!(await deps.deleteReward())) return false;
  await deps.unsubscribe();
  return true;
}

/**
 * Drawing stops entries, so a live reward has to be paused first or viewers keep
 * spending points on entries that are refused.
 */
export async function prepareDraw(
  giveaway: { type: string; status: string; reward_id: string | null },
  deps: { countEntries: () => Promise<number>; pauseReward: () => Promise<void> },
): Promise<'ready' | 'no_entries' | 'reward_live'> {
  if (giveaway.type !== 'redeem' || !giveaway.reward_id || giveaway.status !== 'open') return 'ready';
  // Nothing to draw leaves the giveaway open, so its reward must stay live too.
  if ((await deps.countEntries()) === 0) return 'no_entries';
  try {
    await deps.pauseReward();
    return 'ready';
  } catch {
    return 'reward_live';
  }
}
