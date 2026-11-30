export declare function productIssueTitleKey(issue: {
    code?: unknown;
    cause?: unknown;
    recovery?: unknown;
} | null | undefined): string;
export declare function productIssueTitle(issue: {
    code?: unknown;
    cause?: unknown;
    recovery?: unknown;
    subject?: unknown;
} | null | undefined, t: (key: string, vars?: Record<string, unknown>) => string): string;
