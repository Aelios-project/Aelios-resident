export type SqlScalar = string | number | boolean | null;
export type SqlTag = <T>(strings: TemplateStringsArray, ...values: SqlScalar[]) => T[];
export type WebIdentity = { id: string; name: string; avatar: string | null };

export type LastUsage = { at: number; input: number; cacheRead: number; cacheWrite: number; output: number };
export type LetterOutcome = { status: "written" | "empty" | "failed" | "pending"; error?: string };
