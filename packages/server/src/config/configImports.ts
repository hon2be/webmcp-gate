/**
 * A config file must be one self-contained file: the user approves that file, and nothing else it could pull in.
 * This is a light scan of the source for string-literal module specifiers. It is a guard that gives a clear error before
 * anything runs, not a sandbox: the approved code is code and can still do whatever it likes at runtime.
 */

/** Everything between `import` and `from` (the part that says what is imported). */
const CLAUSE_FROM = /\b(import|export)\s+([\w*${}\s,]+?)\s+from\s*(["'])([^"'\n]+)\3/g;
/** `import "x"`, side effect only. */
const BARE_IMPORT = /\bimport\s*(["'])([^"'\n]+)\1/g;
/** `import("x")` with a literal argument. */
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(["'`])([^"'`\n]+)\1/g;

/** `import type X` and `export type {…}` are erased before anything loads. `import { type X }` is NOT: it still loads the module. */
const isTypeOnly = (clause: string): boolean => /^type\s+[\w*${]/.test(clause);

/** Comments can mention imports, and a URL in a string holds `//`, so only a `//` after space or punctuation counts. */
const withoutComments = (source: string): string =>
    source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[\s;{}(),])\/\/[^\n]*/g, "$1");

/** Only Node's own modules are allowed. Relative, bare, absolute, `file:` and `https:` specifiers all leave the file. */
export const isAllowedSpecifier = (specifier: string): boolean => specifier.startsWith("node:");

/** The module specifiers a config loads at runtime, in source order. */
export function importedSpecifiers(source: string): string[] {
    const code = withoutComments(source);
    const found: { index: number; specifier: string }[] = [];
    for (const match of code.matchAll(CLAUSE_FROM)) {
        if (!isTypeOnly(match[2])) found.push({ index: match.index, specifier: match[4] });
    }
    for (const match of code.matchAll(BARE_IMPORT)) found.push({ index: match.index, specifier: match[2] });
    for (const match of code.matchAll(DYNAMIC_IMPORT)) found.push({ index: match.index, specifier: match[2] });
    return found.sort((a, b) => a.index - b.index).map((item) => item.specifier);
}

/** The first specifier that leaves the file, `null` when the config is self-contained. */
export function findForeignImport(source: string): string | null {
    return importedSpecifiers(source).find((specifier) => !isAllowedSpecifier(specifier)) ?? null;
}
