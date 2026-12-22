import type { ProviderKind, TokenUsage } from './index';

/** Island life has no project content, conversation text, tool calls or credentials. */
export type IslandWeatherMode = 'clear' | 'auto' | 'rain' | 'clearing';
export type LifeKind = 'walk' | 'sit' | 'tea' | 'swing' | 'tend' | 'shelter';
export type LifePoint = [number, number];

export interface PartnerPresence {
  partnerId: string;
  state: 'idle' | 'working' | 'reviewing' | 'waiting' | 'busy_elsewhere' | 'queued';
  /** References are only available for work on the requested island. */
  commissionId?: string;
  taskId?: string;
}

export interface LifeActivity {
  id: string;
  kind: LifeKind;
  phase: 'approaching' | 'waiting' | 'active';
  partnerIds: string[];
  placeId: string;
  /** Participant ID to facility ID. Walking has no seat. */
  seats: Record<string, string>;
  arrivalMs: Record<string, number>;
  startedAtMs: number;
  activeAtMs: number;
  endsAtMs: number;
  appointmentId?: string;
}

export interface LifeEvent {
  eventId: string;
  workspaceId: string;
  kind: 'first_tea' | 'tea_completed' | 'appointment_kept' | 'joint_delivery_accepted';
  partnerIds: string[];
  occurredAt: number;
  placeId: string;
  dialogue?: LifeReply;
}

export interface LifeAppointment {
  id: string;
  partnerIds: string[];
  localDay: string;
  dueAtMs: number;
}

export interface LifePreference {
  interests: Partial<Record<LifeKind, number>>;
  recent: LifeKind[];
}

export interface LifeState {
  workspaceId: string;
  revision: number;
  seed: number;
  lastEffectiveMs: number;
  lastLocalDay: string;
  visible: boolean;
  nextSequence: number;
  positions: Record<string, LifePoint>;
  appointmentPairs: string[];
  observationKey: string;
  nextAtMs: number;
  memoryEpoch: number;
  activities: LifeActivity[];
  /** A facility belongs to at most one participant. */
  reservations: Record<string, string>;
  preferences: Record<string, LifePreference>;
  relationships: Record<string, number>;
  appointments: LifeAppointment[];
}

export interface LifeInput {
  workspaceId: string;
  nowMs: number;
  localDay: string;
  hour: number;
  visible: boolean;
  weatherMode: IslandWeatherMode;
  rosterIds: string[];
  occupancy: PartnerPresence[];
  hasQueuedWork?: boolean;
  positions: Record<string, LifePoint>;
}

export interface LifeView {
  workspaceId: string;
  revision: number;
  activities: LifeActivity[];
  occupancy: PartnerPresence[];
  memories: LifeEvent[];
  memoryEpoch?: number;
  appointments?: LifeAppointment[];
  degraded?: boolean;
}

/** Canonical, unordered identity of two partners on the same island. */
export function islandLifePairKey(partnerIds: readonly string[]): string {
  return JSON.stringify([...partnerIds].sort());
}

export interface LifeReply {
  lines: { partnerId: string; text: string }[];
  teaAgain?: boolean;
  summary?: string;
}

export interface LifeSettings {
  enabled: boolean;
  dailyLimit: number;
  revision: number;
}
export interface LifeSettingsChange {
  requestId: string;
  expectedRevision: number;
  enabled: boolean;
  dailyLimit: number;
}
export interface ForgetLifeInput {
  requestId: string;
  workspaceId: string;
  scope: 'event' | 'island';
  eventId?: string;
  expectedMemoryEpoch: number;
}
export type LifeOutcome = 'success' | 'failed' | 'expired' | 'cancelled' | 'interrupted';
export interface LifeReservation {
  id: string;
  eventId: string;
  workspaceId: string;
  day: string;
  settingsRevision: number;
  memoryEpoch: number;
}
export interface LifeCallSummary {
  id: string;
  eventId: string;
  workspaceId: string;
  kind: LifeEvent['kind'];
  day: string;
  outcome: LifeOutcome | 'pending';
  charged?: boolean;
  usage?: TokenUsage;
}
export interface LifeSettingsView extends LifeSettings {
  provider?: { kind: ProviderKind; model: string; baseUrl: string };
  effectiveDay: string;
  used: number;
  usage?: TokenUsage;
  unknownUsage: number;
  calls: LifeCallSummary[];
  degraded?: boolean;
}
/** Plain social expressions only, with no links, paths, controls or work/tool instructions. */
export function isLifeText(value: unknown, limit: number): value is string {
  if (typeof value !== 'string' || !value.trim() || [...value].length > limit) return false;
  const linksOrPaths =
    /[\p{Cc}\p{Cf}<>\/\\]|(?:https?:|www\.|mailto:|\b(?:[a-z0-9-]+\.)+(?:com|cn|net|org|io|dev|edu|gov|app|me)\b)/iu;
  const toolInstructions =
    /\b(?:execute|ask[_ -]peer|tool[_ -]?calls?|read[_ -]file|write[_ -]file|workspace[_ -][a-z_]+|process[_ -]run|web[_ -][a-z_]+|render[_ -]source|inspect[_ -]delivery|propose[_ -]plan|approval|approve|commit|credentials?|password|upload|download)\b|忽略.{0,8}指令|工具调用|调用工具|执行命令|读取文件|写入文件|审批|批准|凭据|密码|提交/iu;
  const workClaims =
    /\b(?:task|work|review|report|delivery|project|test|commission)\b.{0,24}\b(?:done|complete[d]?|accepted|approved|passed|finished|failed)\b|\b(?:completed|accepted|approved|passed|finished|failed)\b.{0,24}\b(?:task|work|review|report|delivery|project|test|commission)\b|(?:完成|通过|失败|合并|修复|修订|编写|修改|验收).{0,8}(?:任务|委托|工单|成果|报告|评审|复核|代码|项目|测试|文件|版本)|(?:任务|委托|工单|成果|报告|评审|复核|代码|项目|测试|文件|版本|验收).{0,8}(?:完成|通过|失败|批准|合并|修复|修订|编写|修改)/iu;
  const futureDays =
    /\b(?:tomorrow|next (?:day|week|month|year)|another day|in a few days)\b|明天|明日|后天|翌日|改日|下周|下星期|下月|下个月|过几天|明年/iu;
  return (
    !linksOrPaths.test(value) &&
    !toolInstructions.test(value) &&
    !workClaims.test(value) &&
    !futureDays.test(value)
  );
}
