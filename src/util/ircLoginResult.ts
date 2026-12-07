// Login results come only from Twitch's server. Anchoring on the sender keeps a
// viewer from triggering one by typing the same words in chat.
const LOGIN_ACCEPTED = /^(?:@\S+ )?:tmi\.twitch\.tv 001 /;
const LOGIN_REJECTED = /^(?:@\S+ )?:tmi\.twitch\.tv NOTICE \S+ :Login (?:authentication failed|unsuccessful)/;

export function getIrcLoginResult(line: string): 'accepted' | 'rejected' | null {
  if (LOGIN_ACCEPTED.test(line)) return 'accepted';
  if (LOGIN_REJECTED.test(line)) return 'rejected';
  return null;
}
