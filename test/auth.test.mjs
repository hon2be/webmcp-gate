// The auth abstraction: what each scheme says about its caller, the registry and the transport guard
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { userInfo } from "node:os";
import { PROVIDE_SCOPE, SCOPE, authSchemes, createAuth } from "../packages/server/dist/index.mjs";

const CODE = "7K3M9-XQ2A4-BDHP5-WNVY6";
const ORIGIN = "http://localhost:3000";
const credential = (suite, text, { value = suite.verifier.prove(text), origin = ORIGIN, scheme = "proof" } = {}) => ({
    scheme, value, context: { text, origin },
});

describe("proof scheme", () => {
    it("a right proof gives a provider principal for the page's origin", async () => {
        const suite = createAuth("proof", "websocket", { code: CODE });
        const result = await suite.verifier.verify(credential(suite, "tab:aa:bb"));
        assert.deepEqual(result, {
            ok: true,
            principal: { scheme: "proof", role: "provider", subject: ORIGIN, scopes: [PROVIDE_SCOPE], expiresAt: Infinity },
        });
        assert.deepEqual(result.principal.scopes, ["provide"]);
    });

    it("a wrong proof, an empty one and another scheme's credential are refused", async () => {
        const suite = createAuth("proof", "websocket", { code: CODE });
        for (const bad of [{ value: "00".repeat(32) }, { value: "" }, { scheme: "oauth" }]) {
            const result = await suite.verifier.verify(credential(suite, "tab:aa:bb", bad));
            assert.equal(result.ok, false);
            assert.equal(result.failure.code, "bad_credential");
        }
    });

    it("five wrong proofs lock it, and then even the right one is refused", async () => {
        const suite = createAuth("proof", "websocket", { code: CODE });
        for (let i = 0; i < 5; i += 1) await suite.verifier.verify(credential(suite, "tab:aa:bb", { value: "no" }));
        assert.equal(suite.verifier.isLocked(), true);
        const result = await suite.verifier.verify(credential(suite, "tab:aa:bb"));
        assert.equal(result.ok, false);
        assert.equal(result.failure.code, "locked");
    });

    it("has nothing to renew yet, and revoking tells the transport", async () => {
        const seen = [];
        const suite = createAuth("proof", "websocket", { code: CODE, onRevoke: (principal) => seen.push(principal) });
        assert.equal(suite.renewer, null);
        const { principal } = await suite.verifier.verify(credential(suite, "tab:aa:bb"));
        await suite.revoker.revoke(principal);
        assert.deepEqual(seen, [principal]);
    });

    it("makes a random code of the right shape unless a fixed one is given, and a fixed one must look real", () => {
        const first = createAuth("proof", "websocket").verifier.code;
        const second = createAuth("proof", "websocket").verifier.code;
        assert.match(first, /^[0-9A-HJKMNP-TV-Z]{5}(?:-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
        assert.notEqual(first, second);
        assert.equal(createAuth("proof", "websocket", { code: CODE }).verifier.code, CODE);
        assert.throws(() => createAuth("proof", "websocket", { code: "weak" }), /Not a pairing code/);
    });
});

describe("process scheme", () => {
    it("names the local user as a consumer with every scope", async () => {
        const suite = createAuth("process", "stdio");
        const result = await suite.verifier.verify({ scheme: "process", value: "", context: {} });
        assert.deepEqual(result, {
            ok: true,
            principal: {
                scheme: "process",
                role: "consumer",
                subject: userInfo().username,
                scopes: [SCOPE.read, SCOPE.call, SCOPE.upload],
                expiresAt: Infinity,
            },
        });
        assert.deepEqual(result.principal.scopes, ["gate:read", "gate:call", "gate:upload"]);
    });

    it("has no renewer, and revoking does nothing because access ends with the process", async () => {
        const suite = createAuth("process", "stdio");
        assert.equal(suite.renewer, null);
        await assert.doesNotReject(suite.revoker.revoke({ scheme: "process", role: "consumer", subject: "x", scopes: [], expiresAt: Infinity }));
    });
});

describe("the registry", () => {
    it("lists the schemes that exist", () => {
        assert.deepEqual(authSchemes(), ["proof", "process"]);
    });

    it("throws on an unknown scheme, and there is no way to ask for none", () => {
        for (const name of ["none", "None", "NONE", "", "off", "oauth", "constructor", "__proto__"]) {
            assert.throws(() => createAuth(name, "stdio"), /Unknown auth scheme/, JSON.stringify(name));
        }
    });
});

describe("the transport guard", () => {
    it("refuses process on anything but stdio, so an HTTP adapter can't be given it", () => {
        assert.throws(() => createAuth("process", "http"), /can't be used on the http transport/);
        assert.throws(() => createAuth("process", "websocket"), /can't be used on the websocket transport/);
        assert.doesNotThrow(() => createAuth("process", "stdio"));
    });

    it("keeps proof on the page's WebSocket", () => {
        for (const transport of ["stdio", "http"]) assert.throws(() => createAuth("proof", transport), /can't be used/);
        assert.doesNotThrow(() => createAuth("proof", "websocket"));
    });
});

describe("pairing code", () => {
    const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

    it("is 20 characters of the 32-letter alphabet in four groups of five (about 100 bits)", () => {
        const codes = Array.from({ length: 200 }, () => createAuth("proof", "websocket").verifier.code);
        const seen = new Set();
        for (const code of codes) {
            assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}(?:-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
            const chars = code.replaceAll("-", "");
            assert.equal(chars.length, 20);
            for (const char of chars) seen.add(char);
        }
        // 20 characters x 5 bits each; and 4000 samples should have used every symbol, or the choice is skewed
        assert.equal(20 * Math.log2(ALPHABET.length), 100);
        assert.equal(seen.size, ALPHABET.length);
        assert.equal(new Set(codes).size, codes.length, "no repeats in 200 codes");
    });

    it("refuses the old 12-character format as a fixed code", () => {
        assert.throws(() => createAuth("proof", "websocket", { code: "7K3M-9XQ2-A4BD" }), /Not a pairing code/);
        assert.throws(() => createAuth("proof", "websocket", { code: "7K3M9-XQ2A4-BDHP5-WNVYI" }), /Not a pairing code/, "I is not in the alphabet");
    });
});

describe("challenge limit (the relay's proof is a sample to guess the code against)", () => {
    const fresh = () => createAuth("proof", "websocket", { code: CODE }).verifier;

    it("a single honest connect is let through", () => {
        assert.equal(fresh().beginChallenge(), true);
    });

    // the limit in pairing.ts
    const LIMIT = 30;

    it(`lets ${LIMIT} challenges out in a minute and refuses the next one`, () => {
        const verifier = fresh();
        for (let i = 0; i < LIMIT; i += 1) assert.equal(verifier.beginChallenge(1_000 + i), true, `challenge ${i + 1}`);
        assert.equal(verifier.beginChallenge(1_000 + LIMIT), false);
        assert.equal(verifier.beginChallenge(60_999), false, "still inside the window of the first ones");
    });

    it("lets challenges out again once the window has passed", () => {
        const verifier = fresh();
        for (let i = 0; i < LIMIT; i += 1) verifier.beginChallenge(1_000 + i);
        assert.equal(verifier.beginChallenge(1_000 + LIMIT), false);
        // every earlier challenge is older than the window here
        assert.equal(verifier.beginChallenge(61_100), true);
    });

    it("a refused hello is not counted, so a caller that stops is let in after a minute", () => {
        const verifier = fresh();
        for (let i = 0; i < LIMIT; i += 1) verifier.beginChallenge(1_000 + i);
        for (let i = 0; i < 100; i += 1) assert.equal(verifier.beginChallenge(30_000), false);
        // had the refused ones been counted, they would still fill the window here
        assert.equal(verifier.beginChallenge(61_100), true);
    });

    it("is refused while the wrong-proof lockout holds, and that does not use up a challenge", async () => {
        const verifier = fresh();
        for (let i = 0; i < 5; i += 1) await verifier.verify(credential({ verifier }, "tab:aa:bb", { value: "no" }));
        assert.equal(verifier.beginChallenge(), false);
    });
});
