/** What actually happened to an outgoing chat message. */
export interface ChatSendResult {
  /** `rejected`: definitely not in chat. `unknown`: it may or may not be. */
  status: 'sent' | 'rejected' | 'unknown';
  code?: string;
}

/** The connection was never made, so Twitch never saw the message. */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/** Read the first entry of Twitch's send response. */
export function chatSendOutcome(result: any): ChatSendResult {
  if (result?.is_sent === true) return { status: 'sent' };
  if (result?.is_sent === false) {
    return { status: 'rejected', code: String(result.drop_reason?.code || 'dropped') };
  }
  return { status: 'unknown' };
}

/** Classify a send request that threw. */
export function chatSendFailure(err: any): ChatSendResult {
  const status = Number(err?.response?.status);
  if (status >= 400 && status < 500) return { status: 'rejected', code: `http_${status}` };
  if (status) return { status: 'unknown', code: `http_${status}` };
  if (NOT_CONNECTED.has(err?.code)) return { status: 'rejected', code: 'unreachable' };
  return { status: 'unknown', code: err?.code };
}
