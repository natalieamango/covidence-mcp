// ──────────────────────────────────────────────────────────────────────────────
// Covidence MCP — Claude-in-Chrome navigation client
//
// Old approach: hardcoded CSS selectors + Playwright DOM scraping (~500 lines)
// New approach: Claude navigates the browser using read_page / find / computer.
//   The MCP server is now just a thin state layer. All page-reading and clicking
//   is described as tool call instructions that Claude executes directly in
//   Chrome — so the code never breaks when Covidence updates their UI.
// ──────────────────────────────────────────────────────────────────────────────

import { Review, Study, VoteDecision, ScreeningStats, SessionState } from './types.js';

export const BASE_URL = 'https://app.covidence.org';

// ── In-memory session state ───────────────────────────────────────────────────
// This is the only real "server-side" state. Navigation itself is handled by
// Claude using Chrome tools — not by this process.

export class CovicenceState {
  private state: SessionState = { loggedIn: false };

  // Criteria stored per review so Claude doesn't need re-prompting each time
  private criteria: Map<string, string> = new Map();

  // Lightweight vote log (studyId → decision) so Claude can track what's done
  private voteLog: Map<string, { decision: VoteDecision; ts: string }> = new Map();

  markLoggedIn(email: string): void {
    this.state = { loggedIn: true, email };
  }

  markLoggedOut(): void {
    this.state = { loggedIn: false };
  }

  get isLoggedIn(): boolean {
    return this.state.loggedIn;
  }

  get email(): string | undefined {
    return this.state.email;
  }

  setCriteria(reviewId: string, criteria: string): void {
    this.criteria.set(reviewId, criteria);
  }

  getCriteria(reviewId: string): string | null {
    return this.criteria.get(reviewId) ?? null;
  }

  logVote(studyId: string, decision: VoteDecision): void {
    this.voteLog.set(studyId, { decision, ts: new Date().toISOString() });
  }

  getVoteLog(): Array<{ studyId: string; decision: VoteDecision; ts: string }> {
    return Array.from(this.voteLog.entries()).map(([studyId, v]) => ({
      studyId,
      ...v,
    }));
  }

  getVoteCount(): { yes: number; no: number; maybe: number; total: number } {
    const counts = { yes: 0, no: 0, maybe: 0, total: 0 };
    for (const { decision } of this.voteLog.values()) {
      counts[decision]++;
      counts.total++;
    }
    return counts;
  }

  clearVoteLog(): void {
    this.voteLog.clear();
  }
}

// ── Navigation instructions ───────────────────────────────────────────────────
// These are plain-text descriptions of what Claude should do in Chrome.
// Claude reads them and executes the appropriate Chrome tool calls itself.
// No selectors. No DOM queries. Claude understands the page visually.

export const NAV = {
  login: (email: string) =>
    `Navigate to ${BASE_URL}/users/sign_in. ` +
    `Find the email input field and type "${email}". ` +
    `Find the password input field (do not fill it here — ask the user). ` +
    `Click the Sign In / Log In button. ` +
    `Confirm the page has changed away from the sign-in page.`,

  listReviews: () =>
    `Navigate to ${BASE_URL}/reviews. ` +
    `Read the page and extract the title and numeric ID of every review listed. ` +
    `The ID is in each review's URL path (e.g. /reviews/12345). ` +
    `Return the list.`,

  goToScreening: (reviewId: string) =>
    `Navigate to ${BASE_URL}/reviews/${reviewId}/screening/citations. ` +
    `Read the page to understand the current state — how many studies are pending, ` +
    `and whether any require action.`,

  readNextStudy: () =>
    `On the current screening page, read the title, authors, year, journal, and abstract ` +
    `of the first unvoted study. Also extract the study's citation ID from the URL or ` +
    `any data attributes on the page. Return all fields.`,

  readStudyBatch: (n: number) =>
    `On the current Covidence screening page, read all visible pending studies ` +
    `(up to ${n}). For each study extract: citation ID, title, authors, year, ` +
    `journal, abstract. If studies are paginated, note the pagination state. ` +
    `Return a structured list.`,

  castVote: (decision: VoteDecision) =>
    `On the current study page, find the "${decision === 'yes' ? 'Yes / Include' : decision === 'no' ? 'No / Exclude' : 'Maybe / Unsure'}" ` +
    `voting button and click it. Confirm the vote registered ` +
    `(the button state should change, or the page should advance to the next study).`,

  castVoteForStudy: (studyId: string, decision: VoteDecision) =>
    `Navigate to ${BASE_URL}/reviews/{reviewId}/screening/citations/${studyId}. ` +
    `Find and click the "${decision}" vote button. ` +
    `Confirm the vote registered.`,

  getProgress: (reviewId: string) =>
    `Navigate to ${BASE_URL}/reviews/${reviewId}. ` +
    `Read the screening progress section — find the counts for: ` +
    `total studies, pending (not yet screened), included, excluded, maybe/unsure. ` +
    `Return these numbers.`,

  handleConflict: () =>
    `The current study has a screening conflict (reviewers disagreed). ` +
    `Read the conflict details — what did each reviewer vote and why? ` +
    `Return the conflict information so the user can decide.`,
} as const;

// ── Helper: build a full screening session prompt ─────────────────────────────
// This is the "system prompt" Claude uses when running a batch screening session.
// It combines navigation instructions with inclusion/exclusion criteria reasoning.

export function buildScreeningPrompt(
  reviewId: string,
  criteria: string,
  batchSize: number
): string {
  return `
You are screening studies for a systematic review on Covidence (review ID: ${reviewId}).

INCLUSION / EXCLUSION CRITERIA:
${criteria}

WORKFLOW:
1. ${NAV.goToScreening(reviewId)}
2. ${NAV.readStudyBatch(batchSize)}
3. For each study, apply the criteria above and decide: yes (include), no (exclude), or maybe (unclear/borderline).
4. For each decision, briefly state your reasoning (1 sentence).
5. After reasoning through all studies, cast the votes using the Chrome tools:
   - Find the vote button for each study and click the appropriate decision.
   - Or use the bulk vote approach if Covidence supports it on this page.
6. After all votes are cast, read the updated progress and report back.

IMPORTANT:
- "Maybe" means the abstract is ambiguous and the full text should be checked — use it sparingly.
- If a study's abstract is missing or too short to judge, vote "maybe".
- Do not skip studies — vote on every one in the batch.
`.trim();
}
