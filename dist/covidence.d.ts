import { VoteDecision } from './types.js';
export declare const BASE_URL = "https://app.covidence.org";
export declare class CovicenceState {
    private state;
    private criteria;
    private voteLog;
    markLoggedIn(email: string): void;
    markLoggedOut(): void;
    get isLoggedIn(): boolean;
    get email(): string | undefined;
    setCriteria(reviewId: string, criteria: string): void;
    getCriteria(reviewId: string): string | null;
    logVote(studyId: string, decision: VoteDecision): void;
    getVoteLog(): Array<{
        studyId: string;
        decision: VoteDecision;
        ts: string;
    }>;
    getVoteCount(): {
        yes: number;
        no: number;
        maybe: number;
        total: number;
    };
    clearVoteLog(): void;
}
export declare const NAV: {
    readonly login: (email: string) => string;
    readonly listReviews: () => string;
    readonly goToScreening: (reviewId: string) => string;
    readonly readNextStudy: () => string;
    readonly readStudyBatch: (n: number) => string;
    readonly castVote: (decision: VoteDecision) => string;
    readonly castVoteForStudy: (studyId: string, decision: VoteDecision) => string;
    readonly getProgress: (reviewId: string) => string;
    readonly handleConflict: () => string;
};
export declare function buildScreeningPrompt(reviewId: string, criteria: string, batchSize: number): string;
//# sourceMappingURL=covidence.d.ts.map