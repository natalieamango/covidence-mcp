// ──────────────────────────────────────────────────────────────────────────────
// Covidence MCP — shared types
// ──────────────────────────────────────────────────────────────────────────────

export interface Review {
  id: string;
  title: string;
  pendingTitleAbstract?: number;
  pendingFullText?: number;
  stage?: string;
}

export interface Author {
  name: string;
}

export interface Study {
  id: string;
  reviewId: string;
  title: string;
  abstract: string;
  authors?: string;
  year?: string;
  journal?: string;
  doi?: string;
  screeningStage: 'title_abstract' | 'full_text';
}

export type VoteDecision = 'yes' | 'no' | 'maybe';

export interface VoteResult {
  studyId: string;
  vote: VoteDecision;
  success: boolean;
  message: string;
}

export interface BulkVoteItem {
  studyId: string;
  vote: VoteDecision;
  reason?: string;
}

export interface ScreeningStats {
  reviewId: string;
  stage: 'title_abstract' | 'full_text';
  total: number;
  completed: number;
  pending: number;
  included: number;
  excluded: number;
  maybe: number;
}

/** Internal state shared between browser + client modules */
export interface SessionState {
  loggedIn: boolean;
  email?: string;
  cookies?: string;
  csrfToken?: string;
  /** Discovered internal API base (e.g. https://app.covidence.org/api or /reviews) */
  apiBase?: string;
}
