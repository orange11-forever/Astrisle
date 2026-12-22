import { createHash } from 'node:crypto';
import {
  isLifeText,
  type LifeEvent,
  type LifeKind,
  type LifeReply,
  type LifeReservation,
} from '../../contracts/src/island-life';
import type { ProviderInput, RuntimeOptions, TokenUsage } from '../../contracts/src/index';
import type { LifeUsageStore } from '../../persistence/src/life-usage';
import { buildRequest, complete, type Message } from './provider';

const ALIASES = ['A', 'B'] as const;
const KINDS: readonly LifeKind[] = ['walk', 'sit', 'tea', 'swing', 'tend', 'shelter'];
const EVENTS: readonly LifeEvent['kind'][] = [
  'first_tea',
  'tea_completed',
  'appointment_kept',
  'joint_delivery_accepted',
];
export interface LifePromptContext {
  interests: LifeKind[][];
  hour: number;
  recent: LifeEvent['kind'][];
  canTeaAgain: boolean;
}
export function lifeProviderKey(provider: ProviderInput | null): string | undefined {
  if (!provider) return undefined;
  return createHash('sha256')
    .update(JSON.stringify([provider.kind, provider.baseUrl, provider.model]))
    .digest('hex');
}

export function toLifePrompt(event: LifeEvent, context: LifePromptContext): Message[] {
  if (!EVENTS.includes(event.kind) || event.kind === 'tea_completed')
    throw new Error('Ineligible life event');
  const hour = context.hour;
  const period =
    hour >= 6 && hour < 12
      ? 'morning'
      : hour >= 12 && hour < 17
        ? 'afternoon'
        : hour >= 17 && hour < 21
          ? 'evening'
          : 'night';
  return [
    {
      role: 'system',
      content: [
        'Create two brief, friendly lines about the actual island event, in Simplified Chinese or plain text.',
        'Return JSON only: {"lines":[{"partnerId":"A","text":"..."},{"partnerId":"B","text":"..."}],"summary":"...","teaAgain":true}.',
        'Each participant speaks exactly once, each line at most 60 Unicode characters; optional summary at most 120.',
        'Omit teaAgain unless the listed local choice is available for today. It is optional and boolean only.',
        'No other people, links, instructions, tools, work status claims, files or future days.',
      ].join(' '),
    },
    {
      role: 'user',
      content: JSON.stringify({
        participants: ALIASES.map((alias, index) => ({
          alias,
          interests: KINDS.filter((kind) => context.interests[index]?.includes(kind)),
        })),
        event: event.kind,
        place: event.kind === 'joint_delivery_accepted' ? 'island' : 'tea',
        period,
        recent: context.recent.filter((kind) => EVENTS.includes(kind)).slice(0, 5),
        choices: context.canTeaAgain ? ['tea_today'] : [],
      }),
    },
  ];
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

export function parseLifeReply(raw: string, allowed: readonly string[]): LifeReply | undefined {
  try {
    if (raw.length > 4096) return;
    const value: unknown = JSON.parse(raw);
    if (
      !record(value) ||
      !only(value, ['lines', 'summary', 'teaAgain']) ||
      !Array.isArray(value.lines) ||
      value.lines.length !== 2 ||
      allowed.length !== 2 ||
      (value.summary !== undefined && !isLifeText(value.summary, 120)) ||
      (value.teaAgain !== undefined && typeof value.teaAgain !== 'boolean')
    )
      return;
    const lines: LifeReply['lines'] = [];
    for (const line of value.lines as unknown[]) {
      if (
        !record(line) ||
        !only(line, ['partnerId', 'text']) ||
        typeof line.partnerId !== 'string' ||
        !allowed.includes(line.partnerId) ||
        !isLifeText(line.text, 60) ||
        lines.some((other) => other.partnerId === line.partnerId)
      )
        return;
      lines.push({ partnerId: line.partnerId, text: line.text.trim() });
    }
    return {
      lines,
      ...(typeof value.summary === 'string' && { summary: value.summary.trim() }),
      ...(typeof value.teaAgain === 'boolean' && { teaAgain: value.teaAgain }),
    };
  } catch {
    return undefined;
  }
}

interface DialogueOptions {
  usage: LifeUsageStore;
  credentials: RuntimeOptions['getCredentials'];
  memoryEpoch: number;
  settingsRevision: number;
  isCurrent: () => boolean;
  commit: (reservation: LifeReservation, reply: LifeReply, usage?: TokenUsage) => boolean;
}

async function readCredentials(
  read: RuntimeOptions['getCredentials'],
  signal: AbortSignal,
): ReturnType<RuntimeOptions['getCredentials']> {
  let abort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
}

export async function tryLifeDialogue(
  event: LifeEvent,
  context: LifePromptContext,
  signal: AbortSignal,
  options: DialogueOptions,
): Promise<void> {
  const timeout = AbortSignal.timeout(10_000);
  const bounded = AbortSignal.any([signal, timeout]);
  const stillCurrent = () =>
    !bounded.aborted &&
    options.isCurrent() &&
    options.usage.settings().revision === options.settingsRevision;
  const messages = toLifePrompt(event, context);
  let reservation: LifeReservation | undefined;
  let sent = false;
  let usage: TokenUsage | undefined;
  try {
    if (!stillCurrent()) return;
    const settings = await readCredentials(options.credentials, bounded);
    if (!stillCurrent()) return;
    options.usage.checkProvider(lifeProviderKey(settings));
    if (!settings || !stillCurrent()) return;
    buildRequest(settings, messages, []);
    reservation = options.usage.reserveLifeCall(event, Date.now(), options.memoryEpoch);
    if (!reservation) return;
    if (!stillCurrent()) {
      options.usage.finishLifeCall(reservation.id, 'cancelled', undefined, false);
      return;
    }
    sent = true;
    const response = await complete(settings, messages, [], bounded, {
      maxAttempts: 1,
      timeoutMs: 10_000,
      maxResponseBytes: 128 * 1024,
    });
    usage = response.usageIncomplete ? undefined : response.usage;
    if (!stillCurrent()) {
      options.usage.finishLifeCall(reservation.id, signal.aborted ? 'cancelled' : 'expired', usage);
      return;
    }
    const reply = response.calls.length === 0 ? parseLifeReply(response.text, ALIASES) : undefined;
    if (!reply || (reply.teaAgain && !context.canTeaAgain)) {
      options.usage.finishLifeCall(reservation.id, 'failed', usage);
      return;
    }
    reply.lines = reply.lines.map((line) => ({
      partnerId: event.partnerIds[ALIASES.indexOf(line.partnerId as (typeof ALIASES)[number])]!,
      text: line.text,
    }));
    if (!options.commit(reservation, reply, usage))
      options.usage.finishLifeCall(reservation.id, 'expired', usage);
  } catch {
    if (reservation) {
      try {
        options.usage.finishLifeCall(
          reservation.id,
          signal.aborted ? 'cancelled' : timeout.aborted ? 'expired' : 'failed',
          usage,
          sent,
        );
      } catch {
        /* The outstanding reservation is recovered as interrupted on next startup. */
      }
    }
  }
}
