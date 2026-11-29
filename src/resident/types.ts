export type SqlScalar = string | number | boolean | null;
export type SqlTag = <T>(strings: TemplateStringsArray, ...values: SqlScalar[]) => T[];
export type WebIdentity = { id: string; name: string; avatar: string | null };
