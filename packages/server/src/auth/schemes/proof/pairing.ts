/**
 * Pairing code. Only the agent session and its user know it, so a page that fakes an allowed origin still can't connect.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// no I L O U, they get misread
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * 20 characters of 5 bits each, about 100 bits. The relay's proof lets anyone who can connect test code guesses offline,
 * so the code has to be far out of reach of a guessing run (60 bits was not, see docs/security.md).
 */
const CODE_CHARS = 20;
const GROUP_CHARS = 5;
const CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{5}(?:-[0-9A-HJKMNP-TV-Z]{5}){3}$/;

/**
 * Every limit in one place. A wrong proof counts as a failure. A challenge is the proof the relay hands out to a page
 * that said hello: handing them out without a limit gives an attacker as many samples to guess against as it wants.
 */
const LIMITS = { failures: 5, challenges: 10, windowMs: 60_000 } as const;

/** One session's pairing code. */
export class Pairing {
    readonly code: string;
    private failures: number[] = [];
    private challenges: number[] = [];

    /** @param fixed - a given code instead of a random one, for tests and protocol test vectors only */
    constructor(fixed?: string) {
        if (fixed !== undefined) {
            // a fixed code must still look like a real one, or a typo in a test would silently weaken the check
            if (!CODE_PATTERN.test(fixed)) throw new Error(`Not a pairing code: ${fixed}`);
            this.code = fixed;
            return;
        }
        // 256 divides evenly by the 32 letters, so `% 32` has no bias
        const chars = [...randomBytes(CODE_CHARS)].map((byte) => ALPHABET[byte % ALPHABET.length]);
        const groups = Array.from({ length: CODE_CHARS / GROUP_CHARS }, (_, index) => chars.slice(index * GROUP_CHARS, (index + 1) * GROUP_CHARS).join(""));
        this.code = groups.join("-");
    }

    /** Proof of knowing the code: `HMAC-SHA256(code, text)`. */
    prove(text: string): string {
        return createHmac("sha256", this.code).update(text).digest("hex");
    }

    /** Too many wrong tries lately? */
    isLocked(now = Date.now()): boolean {
        this.failures = this.failures.filter((at) => now - at < LIMITS.windowMs);
        return this.failures.length >= LIMITS.failures;
    }

    /**
     * May the relay hand out its proof now? Counts the challenge when it does.
     * Refused while locked, and once 10 went out in the last minute. A refused hello is not counted, so the window
     * keeps sliding and a caller that stops is let in again after a minute.
     */
    beginChallenge(now = Date.now()): boolean {
        if (this.isLocked(now)) return false;
        this.challenges = this.challenges.filter((at) => now - at < LIMITS.windowMs);
        if (this.challenges.length >= LIMITS.challenges) return false;
        this.challenges.push(now);
        return true;
    }

    /** Is the other side's proof right? 5 wrong tries in a minute and the whole minute is refused. */
    verify(proof: unknown, text: string, now = Date.now()): boolean {
        if (this.isLocked(now)) return false;
        const given = Buffer.from(typeof proof === "string" ? proof : "");
        const expected = Buffer.from(this.prove(text));
        const ok = given.length === expected.length && timingSafeEqual(given, expected);
        if (!ok) this.failures.push(now);
        return ok;
    }
}
