// Hardening of the masker. Cases and the fuzz come from the CMS review rounds (digital-textbook-cms-admin origin/vs_dev_cbs 2ad4be704, mask.test.ts):
// the gate is now the one source of the masker, so every finding of the CMS is a test here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMasker, defaultMasker } from "../packages/hooks/dist/index.mjs";

const m = defaultMasker;
const S = "SECRETVALUE12345";
const timed = (fn) => { const t = performance.now(); fn(); return performance.now() - t; };

test("named cases: number, array, escaped JSON, nested, bare boolean", () => {
    assert.ok(!m.maskText('{"password":1234}').includes("1234"));
    assert.ok(!m.maskText(`{"tokens":["${S}"]}`).includes(S));
    assert.ok(!m.maskText(`"{\\"token\\":\\"${S}\\"}"`).includes(S));
    assert.ok(!m.maskText(`log {\\"token\\":\\"${S}\\"} end`).includes(S));
    assert.ok(!/SECRETVALUE|5551234/.test(m.maskText(`{"apiKey":{"a":["${S}",{"b":5551234}]}}`)));
    assert.ok(!m.maskText('x "secret":true,"y":1').includes("true"));
    assert.ok(!m.maskText("a b abcdefghijklmnopqrstuvwxyz0123456789ABCD c").includes("abcdefghijklmnopqrstuvwxyz"));
    assert.ok(!m.maskText(`v Bearer ${S}`).includes(S));
});

test("deeply escaped JSON (8 layers) never leaks", () => {
    let text = `{"token":"${S}"}`;
    for (let i = 0; i < 8; i += 1) text = JSON.stringify(text);
    assert.ok(!m.maskText(text).includes(S));
});

test("closing token needs the same number of backslashes; unclear means hide to the end", () => {
    // value opened with \\\" (3 backslashes) holds a \" and a \\\\\" of other depths, and only the exact one closes it
    const text = `{\\\\\\"token\\\\\\":\\\\\\"${S}\\"x\\\\\\\\\\"${S}2\\\\\\" tail`;
    const out = m.maskText(text);
    assert.ok(!out.includes(S) && !out.includes(`${S}2`), out);
    // never closes: the rest of the text is hidden
    const open = m.maskText(`{\\\\"token\\\\":\\\\"${S} and more ${S}`);
    assert.ok(!open.includes(S), open);
});

test("a header rule applies to what a structure carries, and keys are masked too", () => {
    const out = m.maskValueSafe({ headers: `Authorization: Bearer ${S}`, [`Bearer ${S}`]: 1, nested: [{ note: `Cookie: sid=${S}` }] });
    assert.ok(!JSON.stringify(out).includes(S), JSON.stringify(out));
    assert.ok(!m.maskText(JSON.stringify({ k: `Bearer ${S}` })).includes(S));
});

test("what a person must recognise stays: UUIDs and id values are shown, secrets still hidden", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    const long = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2";
    assert.ok(m.maskText(`Delete item ${uuid}?`).includes(uuid));
    // ids are shown only as a field of a structure (see the next test); in free text a 32+ run is always hidden
    assert.ok(!m.maskText(`{"id":"${long}"}`).includes(long));
    assert.ok(!m.maskText(`userId=${long}`).includes(long));
    assert.ok(!m.maskText(`${long} alone`).includes(long));
    assert.ok(!m.maskText(`{"name":"${long}"}`).includes(long));
    assert.ok(!m.maskText(`{"id":"x","token":"${long}"}`).includes(long));
    assert.ok(!m.maskText(`{"id_token":"${long}"}`).includes(long));
});

test("an approval text is edited in place, never re-serialized: duplicate keys and big integers survive", () => {
    const text = `{"id":12345678901234567890,"id":2,"name":"A","token":"${S}","n":1.0}`;
    const out = m.maskText(text);
    assert.ok(out.includes('"id":12345678901234567890,"id":2,"name":"A"') && out.includes('"n":1.0}'), out);
    assert.ok(!out.includes(S));
    const spaced = '{ "a" :  1 ,\n  "token" : "x" }';
    assert.ok(m.maskText(spaced).startsWith('{ "a" :  1 ,\n  "token" : "'));
});

test("pathological input stays linear", () => {
    const n = 49_000;
    const inputs = ["token=".repeat(n / 6), "token ".repeat(n / 6), '"token'.repeat(n / 6), "\\".repeat(n), `"${"k".repeat(n)}token":1`, "eyJ".repeat(n / 3), "a.".repeat(n / 2),
        "Bearer ".repeat(n / 7), "authorization ".repeat(n / 14), "%3Dtoken".repeat(n / 8), '["token",'.repeat(n / 9), '"'.repeat(n), '\\"'.repeat(n / 2), "'".repeat(n), '"a\\'.repeat(n / 3)];
    for (const input of inputs) assert.ok(timed(() => m.maskText(input)) < 400, input.slice(0, 20));
});

test("hundreds of thousands of unclosed quotes, backslashes and keywords are linear in windows", () => {
    const N = 300_000;
    for (const input of ['"'.repeat(N), "\\".repeat(N), "token".repeat(N / 5), '"token'.repeat(N / 6), 'token="'.repeat(N / 7), '{"token":"'.repeat(N / 10), "%".repeat(N), "a-".repeat(N / 2) + "token=1"]) {
        assert.ok(timed(() => m.maskText(input)) < 3000, input.slice(0, 20));
    }
});

test("the size limits of maskValue: one string and the whole value", () => {
    const small = createMasker({ maxText: 100, maxTotal: 300 });
    const out = small.maskValueSafe({ a: "x ".repeat(500), b: ["y ".repeat(75), "z ".repeat(75), "w ".repeat(75)] });
    assert.ok(JSON.stringify(out).length < 1200, String(JSON.stringify(out).length));
    assert.match(JSON.stringify(out), /size limit/);
});

/** Seeded pseudo random (mulberry32), so a failing case can be made again. */
function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export const FUZZ = { seed: 20261211, cases: 6000 };
const PIECES = ["S3cr3t", "7391846205", "eyJhbGci", "eyJzdWIi", "c2lnLVMz"];
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJTM2NyM3QteHl6In0.c2lnLVMzY3IzdC14eXo";
const KEYS = ["password", "token", "accessToken", "refresh_token", "apiKey", "api-key", "secret", "Authorization", "sessionId", "jsessionid", "credential", "tokens", "passwd", "pwd", "x-auth-token", "access_token", "userToken", "id_token"];
const NOISE = ["name", "list", "data", "meta", "user", "items", "a", "b"];

function generate(random) {
    const pick = (items) => items[Math.floor(random() * items.length)];
    const key = pick(KEYS);
    const scalar = () => pick(["S3cr3t-xyz", `S3cr3t-xyz-${Math.floor(random() * 1000)}`, 7391846205, JWT]);
    const value = () => {
        const kind = Math.floor(random() * 6);
        if (kind === 0) return scalar();
        if (kind === 1) return [scalar(), scalar()];
        if (kind === 2) return { a: scalar(), b: { c: scalar() } };
        if (kind === 3) return [{ x: [scalar()] }];
        return scalar();
    };
    const text = (v) => (typeof v === "object" ? JSON.stringify(v) : String(v));
    const shape = Math.floor(random() * 4);
    let base;
    if (shape === 0) {
        let node = { [key]: value(), [pick(NOISE)]: 1 };
        for (let depth = Math.floor(random() * 4); depth > 0; depth -= 1) node = random() < 0.3 ? [node, { z: 1 }] : { [pick(NOISE)]: node, k: "v" };
        base = JSON.stringify(node, null, pick([0, 0, 1, 2, "\t"]));
    } else if (shape === 1) {
        const v = scalar();
        const joiner = pick(["=", " = ", ": ", ":"]);
        base = pick([`?a=1&${key}=${v}&b=2`, `#${key}=${v}`, `${key}${joiner}${v}`, `Cookie: ${key}=${v}; other=1`]);
    } else if (shape === 2) {
        const v = scalar();
        base = pick([`X-Auth: ${key}: ${v}\r\nHost: a`, `Authorization: Bearer ${typeof v === "string" ? v : "S3cr3t-xyz"}\r\nHost: a`, `Set-Cookie: ${key}=${v}; Path=/`]);
    } else {
        base = `log ${text({ [key]: value(), n: 1 })} end`;
    }
    let out = base;
    const layers = Math.floor(random() * 4);
    const embedded = random() < 0.5;
    for (let i = 0; i < layers; i += 1) {
        const quoted = JSON.stringify(out);
        out = embedded ? quoted.slice(1, -1) : quoted;
    }
    if (embedded && layers) out = `front ${out} back`;
    for (let i = Math.floor(random() * 4); i > 0; i -= 1) out = encodeURIComponent(out);
    return out;
}

export function runFuzz(masker, { seed = FUZZ.seed, cases = FUZZ.cases } = {}) {
    const random = rng(seed);
    const failures = [];
    for (let n = 0; n < cases; n += 1) {
        const input = generate(random);
        const t = performance.now();
        const out = masker.maskValueSafe(input);
        if (performance.now() - t > 100) failures.push(`slow #${n}: ${input.slice(0, 80)}`);
        const leaked = PIECES.find((piece) => out.includes(piece));
        if (leaked) failures.push(`leak #${n} (${leaked}): ${JSON.stringify(input).slice(0, 160)} -> ${JSON.stringify(out).slice(0, 160)}`);
    }
    return failures;
}

test(`fuzz: ${FUZZ.cases} cases (seed ${FUZZ.seed}) leak nothing and finish in time`, () => {
    const started = performance.now();
    assert.deepEqual(runFuzz(m).slice(0, 10), []);
    assert.ok(performance.now() - started < 15_000);
});

test("a short JWT (under 32 chars) is hidden by its shape alone", () => {
    for (const text of ["x eyJhbGciOiJI.eyJzdWIiOiIx.c2ln y", "?t=eyJhbGciOiJI.eyJzdWIiOiIx.c2ln&b=1", "a%20eyJhbGciOiJI.eyJzdWIiOiIx.c2ln"]) {
        assert.ok(!m.maskText(text).includes("eyJhbGci"), text);
    }
});

test("fuzz without a key: a 40-char blob is hidden in every context unless it follows an id key (seed 20261211, 2000 cases)", () => {
    const random = rng(FUZZ.seed);
    const blob = (n) => Array.from({ length: 40 }, () => "abcdefghijklmnopqrstuvwxyz0123456789_-"[Math.floor(random() * 38)]).join("") + String(n % 10);
    for (let n = 0; n < 2000; n += 1) {
        const b = `Zq${blob(n)}`;
        let text = [`value ${b} end`, `{"name":"${b}"}`, `[\"${b}\"]`, `?x=${b}&y=1`, `a: ${b}`, `${b}`][n % 6];
        for (let i = n % 3; i > 0; i -= 1) text = encodeURIComponent(text);
        assert.ok(!m.maskValueSafe(text).includes(b.slice(2, 30)), text);
    }
});

test("single quotes inside a structure do not end it early; unmatched ones hide to the end", () => {
    for (const text of [
        "token=['a]b', 'S3cr3t-xyz']", "token=['a}b', 'S3cr3t-xyz']", "secret={'a': ']', 'b': 'S3cr3t-xyz'}", "token=['a,b', \"]\", 'S3cr3t-xyz']",
        "token=['it\\'s ]', 'S3cr3t-xyz']", "token=[{'k': ['}', 'S3cr3t-xyz']}] tail", "token=['unclosed ] S3cr3t-xyz", "token=[\"a'b]\", 'x', 'S3cr3t-xyz']",
        "{\"password\": ['a\\\"]', 'S3cr3t-xyz']}", "token=[\\'a]b\\', \\'S3cr3t-xyz\\']",
    ]) assert.ok(!m.maskText(text).includes("S3cr3t"), text);
    assert.ok(m.maskText("token=['a]b', 'S3cr3t-xyz'] tail").endsWith("tail"));
});

test("fuzz: single-quote and mixed-quote structures (seed 20261211, 3000 cases)", () => {
    const random = rng(FUZZ.seed);
    const pick = (items) => items[Math.floor(random() * items.length)];
    for (let n = 0; n < 3000; n += 1) {
        const q = () => pick(["'", '"', "'", "\\'", '\\"']);
        const junk = () => pick(["a]b", "a}b", "x,y", "[", "{", "]", "}", "it's", 'say "hi"']);
        const items = Array.from({ length: 1 + Math.floor(random() * 4) }, () => { const a = q(); return `${a}${junk()}${a}`; });
        const secret = `${q()}S3cr3t-xyz${q()}`;
        const at = Math.floor(random() * (items.length + 1));
        items.splice(at, 0, secret);
        const open = pick(["[", "{'k': [", "[{'k': "]);
        const text = `${pick(["token", "password", "apiKey", "secret"])}${pick(["=", ": ", "="])}${open}${items.join(", ")}${pick(["]", "]}", "", "]]"])} tail`;
        const out = m.maskValueSafe(text);
        assert.ok(!out.includes("S3cr3t"), `${text} -> ${out}`);
    }
});

test("the size budget masks first and cuts after: a cut never leaves a piece of a secret", () => {
    const secret = "S3cr3t-abcdefghijklmnopqrstuvwxyz";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJTM2NyM3QteHl6In0.c2lnLVMzY3IzdC14eXo";
    const inputs = [`token="${secret}" tail`, `xx token="${secret}" tail`, `${jwt} tail`, `a ${jwt}`, `{"password":"${secret}"}`, `Authorization: Bearer ${secret}`];
    for (const total of [20, 30, 40, 50, 60, 80]) {
        const masker = createMasker({ maxTotal: total });
        for (const input of inputs) {
            for (let pad = 0; pad < 30; pad += 3) {
                const out = JSON.stringify(masker.maskValueSafe(`${"p".repeat(pad)} ${input}`));
                assert.ok(!/S3cr3t|eyJhbGci|abcdefghijkl|c2lnLVMz/.test(out), `${total}/${pad}: ${out}`);
                assert.ok(!/\[mas(?!ked\])/.test(out), `half mask word: ${out}`);
            }
        }
    }
});

test("the size budget with several items: the last one that does not fit is cut after masking", () => {
    const masker = createMasker({ maxTotal: 60 });
    const out = masker.maskValueSafe(["short one", 'token="S3cr3t-abcdefghijklmnopqrstuvwxyz"', `key=${"v".repeat(200)} token="S3cr3t-zzz"`, "never seen"]);
    const text = JSON.stringify(out);
    assert.ok(!text.includes("S3cr3t") && !text.includes("zzz"), text);
    assert.match(text, /size limit/);
    assert.ok(text.includes("short one"));
});

test("ids are shown only as one plain value under an id key of a structure; files by a short allowlist; everything else stays hidden", () => {
    const hex = "3f2b8c1e9a4d4e6b8c1f2a7d5e9b0c13";
    for (const value of [{ id: hex }, { data: { set_id: hex } }, { articleIdB: hex }, { targetIdx: hex }, { uuid: hex }, { ids: hex }]) {
        assert.ok(JSON.stringify(m.maskValueSafe(value)).includes(hex), JSON.stringify(value));
    }
    // free text never shows a 32+ run, whatever stands before it
    for (const text of [`id="${hex}"`, `data.id=${hex}`, `Delete id ${hex}?`, `id: ${hex}`, `set_id=${hex}`, `/uploads/${hex}/x`, `a\\"${hex}\\"`, `x/${hex}`, `${hex}\\y`]) {
        assert.ok(!m.maskText(text).includes(hex), text);
    }
    // under an id key a value that is not one plain identifier is masked as usual
    for (const bad of [`${hex} token=${S}`, `a b ${hex}`, `${hex},${hex}`, `${hex}.${hex}`, `token-${hex}`, "x".repeat(80), `Bearer ${hex}`]) {
        const out = JSON.stringify(m.maskValueSafe({ id: bad }));
        assert.ok(!out.includes(hex) && !out.includes(S) && !out.includes("xxxxxxxxxxxx"), bad);
    }
    assert.ok(!JSON.stringify(m.maskValueSafe({ id: { nested: hex } })).includes(hex));
    assert.ok(!JSON.stringify(m.maskValueSafe({ id: [hex] })).includes(hex));
    // a secret next to an id key is not shown just because of it
    assert.ok(!m.maskValueSafe({ id: `token=${S}` }).id.includes(S));
    assert.ok(!m.maskValueSafe({ id_token: hex }).id_token.includes(hex));
    assert.ok(!m.maskValueSafe({ name: hex }).name.includes(hex));
    // file names
    assert.ok(m.maskText("file: quarterly-report-of-the-whole-school-final-version.pdf ok").includes("quarterly-report"));
    for (const text of [`${hex}.pdf`, `${hex}.png`, `/a/${hex}.json`, `x${"A1b2C3d4E5f6G7h8".repeat(2)}.pdf`, `report-${"Qw3rTy9uIoPaSd5f"}-final-version-of-the.pdf`, `${"ab".repeat(20)}.exe`, `${"Ab1".repeat(14)}.${"Cd2".repeat(14)}.sig`, `very-long-name-of-a-secret-looking-file-without-ext-${hex}`, `"${hex}.pdf"`, `\\"${hex}.txt\\"`]) {
        const out = m.maskText(`n ${text} y`);
        assert.ok(!out.includes(hex) && !out.includes("A1b2C3d4E5f6G7h8") && !out.includes("Qw3rTy9u") && !out.includes("Ab1Ab1Ab1Ab1Ab1") && !out.includes("abababababab"), text);
    }
    assert.ok(!m.maskText("n quarterly-report-of-the-whole-school-final-version.exe y").includes("quarterly-report"));
    assert.ok(!m.maskText(`${"A1b2C3d4".repeat(6)} alone`).includes("A1b2C3d4A1b2"));
});

test("fuzz: names, paths, escaped quotes and id keys never show a blob (seed 20261211, 4000 cases)", () => {
    const random = rng(FUZZ.seed);
    const pick = (items) => items[Math.floor(random() * items.length)];
    const alphabet = "abcdef0123456789";
    const b64 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
    for (let n = 0; n < 4000; n += 1) {
        const blob = Array.from({ length: 32 + Math.floor(random() * 20) }, () => (random() < 0.5 ? pick(alphabet) : pick(b64))).join("");
        const key = pick(["id", "setId", "article_id", "uuid", "path", "file", "name", "x"]);
        const ext = pick(["pdf", "png", "txt", "json", "zip", "exe", "bin"]);
        const wrap = pick(["", "/", "/a/", "\\", '\\"', '"', "'", "a/b/", "C:\\x\\"]);
        const tail = pick(["", `.${ext}`, `-${ext}`, "/", `.${ext}/z`, `.${blob}.sig`]);
        const shapes = [
            `${key}=${wrap}${blob}${tail}`, `${key}: ${wrap}${blob}${tail}`, `"${key}":"${wrap}${blob}${tail}"`, `${wrap}${blob}${tail}`,
            `id ${wrap}${blob}${tail}`, `token=x id=${wrap}${blob}${tail}`, `[${wrap}${blob}${tail}]`, `\\"${key}\\":\\"${wrap}${blob}${tail}\\"`,
        ];
        const text = pick(shapes);
        const out = m.maskText(text);
        const direct = pick(shapes) === text ? "" : "";
        assert.ok(!out.includes(blob.slice(0, 32)), `${text} -> ${out}${direct}`);
        const asValue = JSON.stringify(m.maskValueSafe({ [key]: `${wrap}${blob}${tail}` }));
        const plain = /^[A-Za-z0-9_-]{1,64}$/.test(`${wrap}${blob}${tail}`);
        if (!/^(id|setId|article_id|uuid)$/.test(key) || !plain) assert.ok(!asValue.includes(blob.slice(0, 32)), asValue);
    }
});

test("a broken %XX with only an encoded delimiter or a secret word hides the whole text; harmless broken text stays", () => {
    for (const text of ["%E0%A4%A%3Fabc123%26x", "%E0%A4%A a%3Db", "%E0%A4%A%23frag", "%E0%A4%A%2Cx", "%E0%A4%A%3Bx", "%E0%A4%A secret", "%E0%A4%A Bearer abc"]) {
        assert.equal(m.maskText(text), "[masked]", text);
    }
    assert.ok(m.maskText("안녕 %E0%A4%A 하세요").includes("안녕"));
});
