/** Shared token-pattern helpers used by both the formatter and the linter. */
import { Token } from './lexer';
import { attributeEnd } from './rules/rewrites';
import { colonKind } from './rules/spacing';

export const isComment = (t: Token): boolean => t.kind === 'comment' || t.kind === 'blockComment';
export const isOp = (t: Token | undefined, text: string): boolean => !!t && t.kind === 'op' && t.text === text;
export const isOpen = (t: Token | undefined, text: string): boolean => !!t && t.kind === 'open' && t.text === text;
export const isIdent = (t: Token | undefined, text?: string): boolean =>
    !!t && t.kind === 'ident' && (text === undefined || t.text === text);

/** Words that can never be the name of a function definition. */
const NOT_A_NAME = new Set([
    'using', 'var', 'set', 'if', 'then', 'else', 'for', 'do', 'loop', 'break', 'return', 'yield', 'case', 'block',
    'spawn', 'sync', 'race', 'rush', 'branch', 'defer', 'class', 'struct', 'interface', 'module', 'enum', 'type',
    'where', 'and', 'or', 'not', 'until', 'while', 'profile', 'array', 'map', 'option', 'tuple',
]);

const TYPE_BODY_KINDS = new Set(['class', 'struct', 'interface', 'enum', 'module']);

/** Splits the tokens between brackets at `openIdx`..`closeIdx` into top-level comma separated items. */
export function splitItems(code: Token[], openIdx: number, closeIdx: number, partner: Map<Token, Token>): Token[][] {
    const items: Token[][] = [];
    let cur: Token[] = [];
    for (let k = openIdx + 1; k < closeIdx; k++) {
        const t = code[k];
        if (t.kind === 'open') {
            const close = partner.get(t);
            const ci = close ? code.indexOf(close, k) : -1;
            if (ci < 0) return items;
            cur.push(...code.slice(k, ci + 1));
            k = ci;
            continue;
        }
        if (isOp(t, ',') || isOp(t, ';')) {
            if (cur.length) items.push(cur);
            cur = [];
            continue;
        }
        cur.push(t);
    }
    if (cur.length) items.push(cur);
    return items;
}

/** True if the bracket group contains a top-level `Name:type` annotation (i.e. looks like a parameter list). */
export function looksLikeParams(code: Token[], openIdx: number, closeIdx: number, partner: Map<Token, Token>): boolean {
    if (closeIdx === openIdx + 1) return true;
    return splitItems(code, openIdx, closeIdx, partner).some((item) => {
        let k = 0;
        if (isOp(item[k], '?')) k++;
        if (isOpen(item[k], '(')) return true;
        return isOp(item[k], ':') || (item[k]?.kind === 'ident' && isOp(item[k + 1], ':'));
    });
}

/**
 * Is this logical line the header of a function definition with a body?
 *
 *   Name<specs>(Params)<effects>:type = ...     (body on this line or indented below)
 *   Name(Params) := ...
 *   (Recv:type).Name(Params):type = ...         (extension method)
 *   (/Qualifier:)Name(Params):type = ...
 *
 * Declarations without a body (`F():void` in an interface, `<native>` digests),
 * calls, and parametric types (`my_box(t:type) := class:`) are not functions.
 */
export function isFunctionDefinition(tokens: Token[], partner: Map<Token, Token>): boolean {
    const code = tokens.filter((t) => !isComment(t));
    let p = 0;
    while (p < code.length && code[p].kind === 'attribute') {
        const end = attributeEnd(code, p, partner);
        if (end < 0) return false;
        p = end;
    }
    // qualifier (Scope:)
    if (isOpen(code[p], '(') && isOp(code[p + 2], ':') && code[p + 3]?.kind === 'close' && code[p + 3].ws === '') p += 4;
    // extension receiver (Recv:type).
    if (isOpen(code[p], '(')) {
        const close = partner.get(code[p]);
        const ci = close ? code.indexOf(close, p) : -1;
        if (!(ci > 0 && isOp(code[ci + 1], '.') && looksLikeParams(code, p, ci, partner))) return false;
        p = ci + 2;
    }
    const name = code[p];
    if (!name || name.kind !== 'ident' || NOT_A_NAME.has(name.text)) return false;
    let q = p + 1;
    while (code[q]?.kind === 'specifier') q++;
    if (!isOpen(code[q], '(') || code[q].ws !== '') return false;
    const close = partner.get(code[q]);
    const ci = close ? code.indexOf(close, q) : -1;
    if (ci < 0) return false;
    let r = ci + 1;
    while (code[r]?.kind === 'specifier') r++;

    let bodyAt: number;
    if (isOp(code[r], ':')) {
        if (colonKind(code, r, partner) !== 'annotation') return false;
        // find the top-level `=` that starts the body, after the return type
        bodyAt = -1;
        for (let k = r + 1; k < code.length; k++) {
            const t = code[k];
            if (t.kind === 'open') {
                const c = partner.get(t);
                const cj = c ? code.indexOf(c, k) : -1;
                if (cj < 0) return false;
                k = cj;
                continue;
            }
            if (isOp(t, '=') || isOp(t, ':=')) {
                bodyAt = k;
                break;
            }
        }
        if (bodyAt < 0) return false; // declaration without a body
    } else if (isOp(code[r], '=') || isOp(code[r], ':=')) {
        if (!looksLikeParams(code, q, ci, partner)) return false;
        bodyAt = r;
    } else {
        return false;
    }
    const rhs = code[bodyAt + 1];
    if (rhs && rhs.kind === 'ident' && TYPE_BODY_KINDS.has(rhs.text)) return false; // parametric type
    return true;
}
