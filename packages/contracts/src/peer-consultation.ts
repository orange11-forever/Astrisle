export type PeerRef = { kind: 'version'; versionId: string } | { kind: 'read'; evidenceId: string };

export interface ReadProof {
  relativePath: string;
  sha256: string;
  bytes: number;
  complete: boolean;
}

export interface PeerExcerpt {
  id: string;
  ref: PeerRef;
  sha256: string;
  excerpt: string;
  relativePath?: string;
}

export interface PeerQuestion {
  partnerId: string;
  question: string;
  refs: PeerRef[];
}

export interface PeerDecision {
  consultationId: string;
  adopted: boolean;
  reason: string;
}

export interface PeerReply {
  status: 'answered' | 'busy' | 'unavailable' | 'limit' | 'stale' | 'cancelled' | 'timeout';
  consultationId?: string;
  answer?: string;
  citations?: string[];
  output?: string;
}

/** Consultation receipts are deliberately separate from independent review evidence. */
export interface PeerConsultation {
  id: string;
  key: string;
  commissionId: string;
  revision: number;
  taskId: string;
  askerId: string;
  partnerId: string;
  question: string;
  evidence: PeerExcerpt[];
  status:
    | Exclude<PeerReply['status'], 'busy' | 'limit'>
    | 'pending'
    | 'adopted'
    | 'declined'
    | 'expired';
  createdAt: string;
  answeredAt?: string;
  answer?: string;
  citations?: string[];
  decision?: { adopted: boolean; reason: string; decidedAt: string };
}
