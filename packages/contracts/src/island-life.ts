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
  positions: Record<string, LifePoint>;
}

export interface LifeView {
  workspaceId: string;
  revision: number;
  activities: LifeActivity[];
  occupancy: PartnerPresence[];
  memories: LifeEvent[];
  degraded?: boolean;
}

/** Canonical, unordered identity of two partners on the same island. */
export function islandLifePairKey(partnerIds: readonly string[]): string {
  return JSON.stringify([...partnerIds].sort());
}
