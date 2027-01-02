// Login results come only from Twitch's server. Anchoring on the sender keeps a
// viewer from triggering one by typing the same words in chat.
const LOGIN_ACCEPTED = /^(?:@\S+ )?:tmi\.twitch\.tv 001 /;
const LOGIN_REJECTED = /^(?:@\S+ )?:tmi\.twitch\.tv NOTICE \S+ :Login (?:authentication failed|unsuccessful)/;

export function getIrcLoginResult(line: string): 'accepted' | 'rejected' | null {
  if (LOGIN_ACCEPTED.test(line)) return 'accepted';
  if (LOGIN_REJECTED.test(line)) return 'rejected';
  return null;
}

// Same anchoring for the other server lines: a chat message that merely contains
// "pong" or "banned" is not one of them.
const PONG = /^(?::\S+ )?PONG(?: |$)/;
const ERROR_NOTICE = /^(?:@\S+ )?:tmi\.twitch\.tv NOTICE \S+ :.*(?:Error logging in|authentication|banned)/;

export function isIrcPong(line: string): boolean {
  return PONG.test(line);
}

export function isIrcErrorNotice(line: string): boolean {
  return ERROR_NOTICE.test(line);
}
