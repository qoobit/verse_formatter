/**
 * Verse tokenizer.
 *
 * Produces a flat token list (including newline tokens) with the original
 * whitespace that preceded each token, so the formatter can make
 * "preserve vs. normalize" decisions and the linter can map back to source
 * positions. Lexing is deliberately strict: anything it does not understand
 * throws a {@link LexError}, and callers treat that as "do not touch this file".
 */

export type TokenKind =
    | 'ident' // identifiers and keywords, including operator'+' style names
    | 'number'
    | 'string'
    | 'char'
    | 'comment' // # line comment (text excludes the newline)
    | 'blockComment' // <# ... #> (nestable) and <#> indented comments
    | 'path' // /Verse.org/Simulation
    | 'specifier' // <public>, <scoped {X}>
    | 'attribute' // @editable
    | 'op'
    | 'open' // ( [ {
    | 'close' // ) ] }
    | 'newline';

export interface Token {
    kind: TokenKind;
    text: string;
    /** Absolute offset of the first character. */
    start: number;
    /** Absolute offset one past the last character. */
    end: number;
    /** Zero-based line of the first character. */
    line: number;
    /** Zero-based column (UTF-16 code units) of the first character. */
    col: number;
    /** Whitespace between the previous token on the same line and this one (or the line indentation for the first token). */
    ws: string;
    /** For strings: [start, end) offsets relative to `start` of each `{...}` interpolation body (exclusive of braces). */
    interps?: Array<[number, number]>;
}

export class LexError extends Error {
    constructor(
        message: string,
        public readonly offset: number,
        public readonly line: number,
        public readonly col: number,
    ) {
        super(`${message} (line ${line + 1}, column ${col + 1})`);
    }
}

const MULTI_OPS = [':=', '+=', '-=', '*=', '/=', '<=', '>=', '<>', '=>', '->', '..'];
const SINGLE_OPS = '=<>+-*/:,.?;^&|!%';
const SPECIFIER_RE = /<[A-Za-z_][A-Za-z0-9_]*(?:[ \t]*\{[^{}\r\n]*\})?>/y;
const NUMBER_RE = /(?:0[xX][0-9A-Fa-f]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)[A-Za-z0-9_]*/y;
const IDENT_RE = /[A-Za-z_][A-Za-z0-9_]*/y;
const PATH_RE = /\/[A-Za-z_][A-Za-z0-9_.\-@/]*/y;
const OPERATOR_NAME_RE = /'[^'\r\n]+'/y;

function isIdentStart(c: string): boolean {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_';
}

export function tokenize(text: string): Token[] {
    const tokens: Token[] = [];
    let i = 0;
    let line = 0;
    let lineStart = 0;
    let ws = '';

    const fail = (msg: string, at = i): never => {
        // compute line/col for `at`
        let l = 0;
        let ls = 0;
        for (let k = 0; k < at; k++) {
            if (text[k] === '\n') {
                l++;
                ls = k + 1;
            }
        }
        throw new LexError(msg, at, l, at - ls);
    };

    const push = (kind: TokenKind, start: number, end: number, extra?: Partial<Token>) => {
        tokens.push({
            kind,
            text: text.slice(start, end),
            start,
            end,
            line,
            col: start - lineStart,
            ws,
            ...extra,
        });
        ws = '';
        // advance line counters across multi-line tokens
        for (let k = start; k < end; k++) {
            if (text[k] === '\n') {
                line++;
                lineStart = k + 1;
            }
        }
        i = end;
    };

    const lastSignificant = (): Token | undefined => {
        for (let k = tokens.length - 1; k >= 0; k--) {
            const t = tokens[k];
            if (t.kind !== 'comment' && t.kind !== 'blockComment') return t;
        }
        return undefined;
    };

    /** Scan a quoted literal starting at `pos` (which holds the quote). Returns end offset. */
    const scanString = (pos: number, interps: Array<[number, number]> | undefined, base: number): number => {
        let k = pos + 1;
        while (k < text.length) {
            const c = text[k];
            if (c === '\\') {
                k += 2;
                continue;
            }
            if (c === '"') return k + 1;
            if (c === '{') {
                const bodyStart = k + 1;
                k = scanInterpolation(bodyStart);
                interps?.push([bodyStart - base, k - base]);
                k++; // skip }
                continue;
            }
            k++;
        }
        return fail('Unterminated string literal', pos);
    };

    /** Scan an interpolation body; returns offset of its closing brace. */
    const scanInterpolation = (pos: number): number => {
        let depth = 0;
        let k = pos;
        while (k < text.length) {
            const c = text[k];
            if (c === '"') {
                k = scanString(k, undefined, 0);
                continue;
            }
            if (c === "'") {
                k = scanChar(k);
                continue;
            }
            if (c === '{') depth++;
            else if (c === '}') {
                if (depth === 0) return k;
                depth--;
            }
            k++;
        }
        return fail('Unterminated string interpolation', pos);
    };

    const scanChar = (pos: number): number => {
        let k = pos + 1;
        while (k < text.length && text[k] !== '\n') {
            if (text[k] === '\\') {
                k += 2;
                continue;
            }
            if (text[k] === "'") return k + 1;
            k++;
        }
        return fail('Unterminated character literal', pos);
    };

    const lineIndentWidth = (from: number): number => {
        let k = from;
        let w = 0;
        while (k < text.length && (text[k] === ' ' || text[k] === '\t')) {
            w += text[k] === '\t' ? 4 : 1;
            k++;
        }
        return w;
    };

    while (i < text.length) {
        const c = text[i];

        if (c === '\r' && text[i + 1] === '\n') {
            push('newline', i, i + 2);
            continue;
        }
        if (c === '\n') {
            push('newline', i, i + 1);
            continue;
        }
        if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') {
            ws += c === '\r' ? '' : c;
            i++;
            continue;
        }
        if (c === '﻿' && i === 0) {
            i++;
            lineStart = 1;
            continue;
        }

        // Comments
        if (c === '<' && text[i + 1] === '#') {
            if (text[i + 2] === '>') {
                // Indented comment: rest of line plus following lines indented deeper than this line.
                const base = lineIndentWidth(lineStart);
                let end = text.indexOf('\n', i);
                if (end === -1) end = text.length;
                let lastContentEnd = end;
                while (end < text.length) {
                    const next = end + 1;
                    let nextEnd = text.indexOf('\n', next);
                    if (nextEnd === -1) nextEnd = text.length;
                    const content = text.slice(next, nextEnd).replace(/\r$/, '');
                    if (content.trim() === '') {
                        end = nextEnd;
                        continue;
                    }
                    if (lineIndentWidth(next) > base) {
                        end = nextEnd;
                        lastContentEnd = nextEnd;
                        continue;
                    }
                    break;
                }
                let stop = lastContentEnd;
                if (text[stop - 1] === '\r') stop--;
                push('blockComment', i, stop);
                continue;
            }
            let depth = 0;
            let k = i;
            while (k < text.length) {
                if (text[k] === '<' && text[k + 1] === '#') {
                    depth++;
                    k += 2;
                    continue;
                }
                if (text[k] === '#' && text[k + 1] === '>') {
                    depth--;
                    k += 2;
                    if (depth === 0) break;
                    continue;
                }
                k++;
            }
            if (depth !== 0) fail('Unterminated block comment');
            push('blockComment', i, k);
            continue;
        }
        if (c === '#') {
            let end = text.indexOf('\n', i);
            if (end === -1) end = text.length;
            if (text[end - 1] === '\r') end--;
            push('comment', i, end);
            continue;
        }

        if (c === '"') {
            const interps: Array<[number, number]> = [];
            const end = scanString(i, interps, i);
            push('string', i, end, { interps });
            continue;
        }
        if (c === "'") {
            push('char', i, scanChar(i));
            continue;
        }

        if (c >= '0' && c <= '9') {
            NUMBER_RE.lastIndex = i;
            const m = NUMBER_RE.exec(text)!;
            push('number', i, i + m[0].length);
            continue;
        }

        if (isIdentStart(c)) {
            IDENT_RE.lastIndex = i;
            const m = IDENT_RE.exec(text)!;
            let end = i + m[0].length;
            if ((m[0] === 'operator' || m[0] === 'prefix' || m[0] === 'postfix') && text[end] === "'") {
                OPERATOR_NAME_RE.lastIndex = end;
                const q = OPERATOR_NAME_RE.exec(text);
                if (q) end += q[0].length;
            }
            push('ident', i, end);
            continue;
        }

        if (c === '@' && isIdentStart(text[i + 1] ?? '')) {
            IDENT_RE.lastIndex = i + 1;
            const m = IDENT_RE.exec(text)!;
            push('attribute', i, i + 1 + m[0].length);
            continue;
        }

        if (c === '/' && isIdentStart(text[i + 1] ?? '')) {
            const prev = lastSignificant();
            const startsLine = !prev || prev.kind === 'newline';
            if (
                startsLine ||
                (prev!.kind === 'open' && (prev!.text === '{' || prev!.text === '(')) ||
                (prev!.kind === 'op' && (prev!.text === ',' || prev!.text === ';')) ||
                (prev!.kind === 'ident' && prev!.text === 'using')
            ) {
                PATH_RE.lastIndex = i;
                const m = PATH_RE.exec(text)!;
                push('path', i, i + m[0].length);
                continue;
            }
        }

        if (c === '<' && isIdentStart(text[i + 1] ?? '') && ws === '') {
            const prev = tokens[tokens.length - 1];
            if (
                prev &&
                (prev.kind === 'ident' ||
                    prev.kind === 'specifier' ||
                    (prev.kind === 'close' && prev.text === ')'))
            ) {
                SPECIFIER_RE.lastIndex = i;
                const m = SPECIFIER_RE.exec(text);
                if (m) {
                    push('specifier', i, i + m[0].length);
                    continue;
                }
            }
        }

        if (c === '(' || c === '[' || c === '{') {
            push('open', i, i + 1);
            continue;
        }
        if (c === ')' || c === ']' || c === '}') {
            push('close', i, i + 1);
            continue;
        }

        const two = text.slice(i, i + 2);
        if (MULTI_OPS.includes(two)) {
            push('op', i, i + 2);
            continue;
        }
        if (SINGLE_OPS.includes(c)) {
            push('op', i, i + 1);
            continue;
        }

        fail(`Unexpected character '${c}'`);
    }
    return tokens;
}

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/**
 * Returns a map from bracket token index to its partner's index.
 * Throws a LexError if brackets are unbalanced.
 */
export function matchBrackets(tokens: Token[]): Map<number, number> {
    const result = new Map<number, number>();
    const stack: number[] = [];
    tokens.forEach((t, idx) => {
        if (t.kind === 'open') stack.push(idx);
        else if (t.kind === 'close') {
            const openIdx = stack.pop();
            if (openIdx === undefined || PAIRS[tokens[openIdx].text] !== t.text) {
                throw new LexError(`Unbalanced '${t.text}'`, t.start, t.line, t.col);
            }
            result.set(openIdx, idx);
            result.set(idx, openIdx);
        }
    });
    if (stack.length) {
        const t = tokens[stack[stack.length - 1]];
        throw new LexError(`Unclosed '${t.text}'`, t.start, t.line, t.col);
    }
    return result;
}

export const isTrivia = (t: Token): boolean => t.kind === 'comment' || t.kind === 'blockComment' || t.kind === 'newline';
