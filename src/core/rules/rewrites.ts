import { Token } from '../lexer';
import { LogicalLine } from '../lines';

const isComment = (t: Token) => t.kind === 'comment' || t.kind === 'blockComment';

/**
 * `name := class():` → `name := class:` and `class<concrete>()` → `class<concrete>`.
 * Only removes a `()` pair that is empty and directly follows `class` (plus specifiers).
 */
export function removeEmptyClassParens(line: LogicalLine): void {
    const toks = line.tokens;
    for (let i = 0; i < toks.length; i++) {
        if (toks[i].kind !== 'ident' || toks[i].text !== 'class') continue;
        const prev = toks[i - 1];
        // must be a definition (`:=` before `class`, optionally with specifiers between)
        if (!prev || prev.kind !== 'op' || prev.text !== ':=') continue;
        let k = i + 1;
        while (toks[k] && toks[k].kind === 'specifier') k++;
        const open = toks[k];
        const close = toks[k + 1];
        if (
            open && open.kind === 'open' && open.text === '(' &&
            close && close.kind === 'close' && close.text === ')' &&
            close.ws === ''
        ) {
            toks.splice(k, 2);
        }
    }
}

/** Returns the index after an attribute starting at `i` (including its argument groups). */
export function attributeEnd(toks: Token[], i: number, partner: Map<Token, Token>): number {
    let k = i + 1;
    // @attr(args) — directly attached
    if (toks[k] && toks[k].kind === 'open' && toks[k].text === '(' && toks[k].ws === '') {
        const close = partner.get(toks[k]);
        const ci = close ? toks.indexOf(close, k) : -1;
        if (ci < 0) return -1;
        k = ci + 1;
    }
    // @attr {Key := Value} — may be separated by a space
    if (toks[k] && toks[k].kind === 'open' && toks[k].text === '{') {
        const close = partner.get(toks[k]);
        const ci = close ? toks.indexOf(close, k) : -1;
        if (ci < 0) return -1;
        k = ci + 1;
    }
    return k;
}

/**
 * `@editable Foo:int = 1` → `@editable` / `Foo:int = 1` at the same depth.
 * Returns the replacement lines (or the original line if nothing to do).
 */
export function splitAttributes(line: LogicalLine, partner: Map<Token, Token>): LogicalLine[] {
    const toks = line.tokens;
    if (line.continuation || toks.length === 0 || toks[0].kind !== 'attribute') return [line];
    if (line.startLine !== line.endLine) return [line];

    const groups: Token[][] = [];
    let i = 0;
    while (i < toks.length && toks[i].kind === 'attribute') {
        const end = attributeEnd(toks, i, partner);
        if (end < 0) return [line];
        groups.push(toks.slice(i, end));
        i = end;
    }
    const rest = toks.slice(i);
    if (rest.length === 0 || rest.every(isComment)) return [line];

    const make = (tokens: Token[]): LogicalLine => ({ ...line, tokens, commentOnly: false });
    return [...groups.map(make), make(rest)];
}

/** `using { /Path }` (optionally followed by a comment) → the path text, else undefined. */
function usingPath(line: LogicalLine): string | undefined {
    const t = line.tokens.filter((x) => !isComment(x));
    if (
        t.length === 4 &&
        t[0].kind === 'ident' && t[0].text === 'using' &&
        t[1].kind === 'open' && t[1].text === '{' &&
        t[2].kind === 'path' &&
        t[3].kind === 'close' && t[3].text === '}' &&
        line.startLine === line.endLine &&
        !line.continuation
    ) {
        return t[2].text;
    }
    return undefined;
}

/** Sort contiguous runs of single-line `using { /Path }` statements at the same depth. */
export function sortUsings(lines: LogicalLine[]): LogicalLine[] {
    const out = lines.slice();
    let i = 0;
    while (i < out.length) {
        const p = usingPath(out[i]);
        if (p === undefined) {
            i++;
            continue;
        }
        let j = i + 1;
        while (j < out.length && usingPath(out[j]) !== undefined && out[j].depth === out[i].depth) j++;
        const run = out.slice(i, j);
        run.sort((x, y) => {
            const a = usingPath(x)!;
            const b = usingPath(y)!;
            const la = a.toLowerCase();
            const lb = b.toLowerCase();
            if (la !== lb) return la < lb ? -1 : 1;
            return a < b ? -1 : a > b ? 1 : 0;
        });
        out.splice(i, run.length, ...run);
        i = j;
    }
    return out;
}
