import axios from 'axios';
import logger from '@/util/logger';
import { botControlHeaders, botControlUrl } from '@/util/botControl';
import { BOT_CONTROL_TIMEOUT_MS } from '@/util/httpTimeouts';

/**
 * Asks the bot process to join or leave a channel. The web process has no chat
 * connections of its own. Returns false when the bot process did not confirm.
 */
export async function setBotInChannel(
  channel: { username: string; twitch_user_id?: string | null },
  present: boolean,
): Promise<boolean> {
  const endpoint = present ? 'add-channel' : 'remove-channel';
  try {
    await axios.post(
      `${botControlUrl}/${endpoint}`,
      { username: channel.username, twitch_user_id: channel.twitch_user_id },
      { headers: botControlHeaders(), timeout: BOT_CONTROL_TIMEOUT_MS },
    );
    return true;
  } catch (error: any) {
    logger.warn(`[BotControl] ${endpoint} failed for ${channel.username}: ${error?.message || error}`);
    return false;
  }
}
