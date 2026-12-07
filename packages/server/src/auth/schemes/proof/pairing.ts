/**
 * Pairing code. Only the agent session and its user know it, so a page that fakes an allowed origin still can't connect.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// no I L O U, they get misread
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ALPHABET_SIZE = 32;
// the bit mask below is only unbiased for a power of two, so fail loudly if the alphabet ever changes
if (ALPHABET.length !== ALPHABET_SIZE) throw new Error("The pairing alphabet must have exactly 32 letters");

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
 * The limit is shared on purpose: a caller that can connect can use it up and keep the real page out for a minute.
 * That was chosen over leaving proof collection open; 30 leaves room for a developer who reloads the page a lot.
 */
const LIMITS = { failures: 5, challenges: 30, windowMs: 60_000 } as const;

/** One session's pairing code. */
export class Pairing {
    code: string;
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
        this.code = this.newCode();
    }

    newCode(): string {
        // the low 5 bits of a random byte pick one of exactly 32 letters, so no letter is likelier than another
        const chars = [...randomBytes(CODE_CHARS)].map((byte) => ALPHABET[byte & (ALPHABET_SIZE - 1)]);
        const groups = Array.from({ length: CODE_CHARS / GROUP_CHARS }, (_, index) => chars.slice(index * GROUP_CHARS, (index + 1) * GROUP_CHARS).join(""));
        return groups.join("-");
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
