export type CliIdentity = { status: "unverified" } | {
    status: "verified"; publisher: string; product: string; method: string;
};
export interface AccountIdentity { provider: string; issuer: string; subject: string; expiresAt: number }
export interface SessionIdentity { version: 1; cli: CliIdentity; account?: AccountIdentity }

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const fields = (obj: Record<string, unknown>, names: string[]) => Object.keys(obj).every((key) => names.includes(key));
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max && /^[\x21-\x7e]+$/.test(value);
const id = (value: unknown): value is string => text(value, 128) && /^[a-z0-9][a-z0-9._-]*$/.test(value);

export function isIdentityIssuer(value: unknown): value is string {
    if (!text(value, 2048)) return false;
    try {
        const url = new URL(value);
        return value.startsWith("https://") && !/[?#\\]/.test(value) && !url.username && !url.password;
    } catch { return false; }
}

export function parseSessionIdentity(value: unknown, now = Date.now()): SessionIdentity | undefined {
    if (!record(value) || !fields(value, ["version", "cli", "account"]) || !record(value.cli)) return;
    const legacy = value.version === undefined;
    if (!legacy && value.version !== 1) return;
    const source = value.cli;
    let cli: CliIdentity;
    if (source.status === "unverified" && fields(source, ["status"])) cli = { status: "unverified" };
    else {
        if (source.status !== "verified" || !id(source.product) || !id(source.method)) return;
        let publisher = source.publisher;
        if (legacy) {
            if (!fields(source, ["status", "product", "method"]) || source.method !== "macos-signed-stdio-peer") return;
            if (source.product === "codex") publisher = "https://openai.com";
            else if (source.product === "claude-code") publisher = "https://anthropic.com";
            else return;
        } else if (!fields(source, ["status", "publisher", "product", "method"])) return;
        if (!isIdentityIssuer(publisher)) return;
        cli = { status: "verified", publisher, product: source.product, method: source.method };
    }
    if (value.account === undefined) return { version: 1, cli };
    const a = value.account;
    if (!record(a) || !fields(a, legacy ? ["provider", "subject", "expiresAt"] : ["provider", "issuer", "subject", "expiresAt"])) return;
    const issuer = legacy && a.provider === "OpenAI" ? "https://auth.openai.com" : a.issuer;
    if (!isIdentityIssuer(issuer) || !text(a.provider, 253) || !text(a.subject, 255) ||
        typeof a.expiresAt !== "number" || !Number.isSafeInteger(a.expiresAt) || a.expiresAt <= now) return;
    return { version: 1, cli, account: { issuer, provider: a.provider, subject: a.subject, expiresAt: a.expiresAt } };
}

export function identityForPeer(identity: SessionIdentity | undefined, version: unknown) {
    if (!identity || version === 1) return identity;
    const { cli, account } = identity;
    if (version !== undefined || (account && (account.issuer !== "https://auth.openai.com" || account.provider !== "OpenAI"))) return;
    if (cli.status === "verified" && (cli.method !== "macos-signed-stdio-peer" ||
        !((cli.product === "codex" && cli.publisher === "https://openai.com") ||
          (cli.product === "claude-code" && cli.publisher === "https://anthropic.com")))) return;
    return {
        cli: cli.status === "verified" ? { status: cli.status, product: cli.product, method: cli.method } : cli,
        ...(account && { account: { provider: account.provider, subject: account.subject, expiresAt: account.expiresAt } }),
    };
}
