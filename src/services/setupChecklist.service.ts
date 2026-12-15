/**
 * Setup checklist: shows a streamer whether FinalsRS actually works for them,
 * not just whether they clicked through sign-up. Built from durable state so it
 * stays correct across restarts.
 */
export interface SetupChecklistInput {
  playerId: string | null;
  botEnabled: boolean;
  authRevoked: boolean;
  chatReadinessCode: string | null;
  successfulCommands: number;
}

export interface SetupStep {
  id: 'twitch' | 'embark' | 'bot' | 'command';
  label: string;
  done: boolean;
  hint?: string;
}

export interface SetupChecklist {
  steps: SetupStep[];
  complete: boolean;
}

export function buildSetupChecklist(input: SetupChecklistInput): SetupChecklist {
  const botBlocker = input.authRevoked
    ? 'Twitch access was revoked. Sign in again to reconnect the bot.'
    : input.chatReadinessCode
      ? 'The bot is connected but Twitch is blocking its messages. See the notice above.'
      : !input.botEnabled
        ? 'Turn the bot on from the status strip.'
        : undefined;

  const botDone = !botBlocker;
  const steps: SetupStep[] = [
    { id: 'twitch', label: 'Twitch connected', done: !input.authRevoked, hint: input.authRevoked ? 'Sign in again to reconnect.' : undefined },
    { id: 'embark', label: 'Embark ID confirmed', done: Boolean(input.playerId), hint: input.playerId ? undefined : 'Link your Embark ID in settings.' },
    { id: 'bot', label: 'Bot ready in chat', done: botDone, hint: botBlocker },
    {
      id: 'command',
      label: 'First command answered',
      done: input.successfulCommands > 0,
      hint: input.successfulCommands > 0 ? undefined : 'Type !rank in your chat to test it.',
    },
  ];
  return { steps, complete: steps.every((step) => step.done) };
}
