export interface ChatEligibility {
  bot_enabled: boolean;
  auth_revoked?: boolean;
  banned: boolean;
}

/** Why the bot must stay out of a channel's chat, or null when it may run. */
export function chatBlockReason(channel: ChatEligibility): 'banned' | 'disabled' | 'auth_revoked' | null {
  if (channel.banned) return 'banned';
  if (!channel.bot_enabled) return 'disabled';
  if (channel.auth_revoked) return 'auth_revoked';
  return null;
}
