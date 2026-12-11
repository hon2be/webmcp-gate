// The masker is the one place secrets are hidden. Every spelling a token can take must come out hidden.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMasker, defaultMasker, maskTextSafe, maskValueSafe } from "../packages/hooks/dist/index.mjs";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
const SECRET = "s3cr3t-token-value-0123456789";
const variants = {
    jwt: `x ${JWT} y`,
    bearer: `Authorization: Bearer ${SECRET}`,
    bearerOnly: `Bearer ${SECRET}`,
    cookie: `Cookie: accessToken=${SECRET}; other=1`,
    setCookie: `accessToken=${SECRET}; Secure; HttpOnly`,
    queryToken: `https://a.example/x?id=1&token=${SECRET}&b=2`,
    queryFirst: `https://a.example/x?token=${SECRET}`,
    hash: `https://a.example/#access_token=${SECRET}`,
    refresh: `refreshToken=${SECRET}`,
    jsonKey: JSON.stringify({ accessToken: SECRET }),
    jsonNested: JSON.stringify({ a: { b: [{ refresh_token: SECRET }] } }),
    jsonEscaped: `{"note":"x","token":"${SECRET}"}`,
    encodedEq: `token%3D${SECRET}`,
    encodedColon: `token%3A${SECRET}`,
    twiceEncoded: `token%253D${SECRET}`,
    upper: `TOKEN=${SECRET}`,
    spaced: `token = ${SECRET}`,
    colon: `token: ${SECRET}`,
    password: `password=${SECRET}`,
    apiKey: `api_key=${SECRET}`,
    secret: `client_secret=${SECRET}`,
    newline: `a\ntoken=${SECRET}\nb`,
    brokenEscape: `token=${SECRET}%ZZ%`,
    brokenKeyword: `%E0%A4%A token=${SECRET}`,
    longKey: `${"k".repeat(300)}token=${SECRET}`,
    jwtInUrl: `https://a.example/?t=${JWT}`,
};

for (const [name, text] of Object.entries(variants)) {
    test(`masker hides ${name}`, () => {
        const out = defaultMasker.maskTextSafe(text);
        assert.ok(!out.includes(SECRET), `leaked: ${out}`);
        assert.ok(!out.includes(JWT), `leaked jwt: ${out}`);
        assert.ok(!defaultMasker.maskValueSafe({ deep: [text] }).deep[0].includes(SECRET));
    });
}

test("masker leaves harmless text alone", () => {
    assert.equal(maskTextSafe("hello world, 3 results"), "hello world, 3 results");
    assert.deepEqual(maskValueSafe({ a: 1, b: ["x"], c: null }), { a: 1, b: ["x"], c: null });
});

test("masker never throws and fails closed on odd input", () => {
    const loop = {}; loop.self = loop;
    assert.doesNotThrow(() => maskValueSafe(loop));
    assert.doesNotThrow(() => maskTextSafe(undefined));
    const hostile = { get boom() { throw new Error(`token=${SECRET}`); } };
    assert.ok(!JSON.stringify(maskValueSafe(hostile)).includes(SECRET));
});

test("pathological inputs finish quickly", () => {
    const started = Date.now();
    for (const text of ["%".repeat(200_000), "token=".repeat(50_000), `"${"\\".repeat(100_000)}`, "a=".repeat(100_000), "%41".repeat(100_000)]) defaultMasker.maskTextSafe(text);
    assert.ok(Date.now() - started < 8000, "too slow");
});

test("a secret across the 50k window boundary is hidden", () => {
    const text = `${"a".repeat(49_990)}token=${SECRET} tail`;
    assert.ok(!defaultMasker.maskTextSafe(text).includes(SECRET));
    const quoted = `{"k":"${"a".repeat(49_980)}","token":"${SECRET}"}`;
    assert.ok(!defaultMasker.maskTextSafe(quoted).includes(SECRET));
});

test("extra patterns and the mask word can be set", () => {
    const masker = createMasker({ mask: "[가림]", extraPatterns: [[/wgate1\.\d+\.[A-Za-z0-9_-]+/g, "[가림]"]] });
    const out = masker.maskTextSafe("connect wgate1.4001.abcDEF123 now");
    assert.equal(out, "connect [가림] now");
});

// Cases taken from the CMS review fixes (digital-textbook-cms-admin origin/vs_dev_cbs 614e48345, mask.test.ts "보안 리뷰 3건").
const CMS = "SECRETVALUE12345";
test("CMS 614e48345: an open quoted value at the cut boundary leaves no head", () => {
    for (const pad of [49_980, 49_990, 49_996, 49_992]) {
        const out = defaultMasker.maskTextSafe(`${" ".repeat(pad - 8)}token="${CMS}${"z".repeat(100)}`);
        assert.ok(!out.includes("SECRET"), `pad ${pad}`);
    }
});

test("CMS 614e48345: keys of 65+ chars and JSON keys of 201+ chars are hidden", () => {
    const longKey = `${"a".repeat(80)}token`;
    for (const text of [`?${longKey}=${CMS}`, `x ${longKey}: ${CMS}`, `{"${"k".repeat(250)}Token":"${CMS}"}`, `${"a".repeat(80)}token%3D${CMS}`]) {
        assert.ok(!defaultMasker.maskTextSafe(text).includes(CMS), text.slice(-40));
    }
});

test("CMS 614e48345: broken %XX mixed with escaped delimiters does not leak", () => {
    for (const text of [`%E0%A4%A%26token%3D${CMS}`, `%E0%A4%A&x=%3Ftoken%3D${CMS}%26a%3D1`, `a%20token%3D${CMS}%22%E0%A4`, `%E0%A4%A%2523token%253D${CMS}`, `%C0%AFtoken%3A${CMS}`]) {
        assert.ok(!defaultMasker.maskTextSafe(text).includes(CMS), text);
    }
    const out = defaultMasker.maskTextSafe(`%E0%A4%A secret%3D${CMS}`);
    assert.ok(!out.includes("%3D") && !out.includes(CMS));
});

test("CMS 614e48345: pathological key inputs finish in time", () => {
    for (const input of ["token".repeat(20_000), `${"a-".repeat(25_000)}token=1`, `"${"\\".repeat(50_000)}`, '"token'.repeat(9_000), `${"k".repeat(49_000)}token%3D`]) {
        const started = performance.now();
        defaultMasker.maskTextSafe(input);
        assert.ok(performance.now() - started < 1500);
    }
});

test("a secret is hidden wherever the 50k cut falls (JSON, pairs, long strings)", () => {
    const S = "s3cr3t-token-value-0123456789";
    const shapes = [
        (n) => `{"k":"${"a".repeat(n)}","token":"${S}"}`,
        (n) => `{"k":"${"a".repeat(n)}", "accessToken": "${S}"}`,
        (n) => `${" ".repeat(n)}token="${S}" x`,
        (n) => `${"a".repeat(n)}&token=${S}&b=1`,
        (n) => `[${'"x",'.repeat(Math.floor(n / 4))}{"password":"${S}"}]`,
        (n) => `${"w ".repeat(Math.floor(n / 2))}Authorization: Bearer ${S}`,
    ];
    for (const shape of shapes) {
        for (let n = 49_700; n <= 50_300; n += 13) {
            const out = defaultMasker.maskTextSafe(shape(n));
            assert.ok(!out.includes(S), `leak at ${n}: ${shape(n).slice(0, 12)}`);
        }
    }
});
