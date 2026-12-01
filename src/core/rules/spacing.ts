import { Token } from '../lexer';
import { FormatOptions } from '../options';

/** Keywords followed by a space before `(`: `if (X)`, `for (X:Y)`. */
const SPACE_BEFORE_PAREN = new Set([
    'if', 'for', 'case', 'while', 'until', 'and', 'or', 'not', 'return', 'then', 'else', 'do',
    'yield', 'where', 'in', 'set', 'var',
]);

/** Keywords whose `{ ... }` body is a code block: `using { /X }`, `spawn { F() }`. */
const BLOCK_BRACE = new Set([
    'using', 'spawn', 'block', 'branch', 'defer', 'sync', 'race', 'rush', 'loop', 'do', 'then', 'else',
]);

/** Keywords that introduce an indented block with `:`. */
export const BLOCK_COLON_HEAD = new Set([
    'else', 'then', 'do', 'loop', 'block', 'spawn', 'sync', 'race', 'rush', 'branch', 'defer', 'class',
    'struct', 'interface', 'module', 'enum', 'if', 'for', 'case', 'until', 'while', 'profile',
]);

/** Keywords after which `-`/`+`/`?` are prefix operators. */
const UNARY_AFTER_KEYWORD = new Set([
    'return', 'if', 'then', 'else', 'and', 'or', 'not', 'set', 'var', 'yield', 'do', 'in', 'where', 'case',
    'for', 'break', 'until', 'while',
]);

/** Keywords that must be separated from a preceding `)`/`]`. */
const SEPARATED_KEYWORDS = new Set(['then', 'else', 'do', 'and', 'or', 'where', 'in']);

const ASSIGN_OPS = new Set([':=', '=', '+=', '-=', '*=', '/=', '=>', '->']);
const BINARY_OPS = new Set(['+', '-', '*', '/', '<', '>', '<=', '>=', '<>']);

export type ColonKind = 'annotation' | 'block' | 'qualifier';

export interface SpacingContext {
    options: FormatOptions;
    /** Bracket partner lookup (open ↔ close). */
    partner: Map<Token, Token>;
    /** `{` tokens whose contents get inner spaces: `using { /X }`. */
    spacedBraces: Set<Token>;
}

const isWord = (t: Token) =>
    t.kind === 'ident' ||
    t.kind === 'number' ||
    t.kind === 'string' ||
    t.kind === 'char' ||
    t.kind === 'path' ||
    t.kind === 'attribute';

const isOp = (t: Token | undefined, text: string) => !!t && t.kind === 'op' && t.text === text;

/** Original spacing, normalized to a single space or nothing. */
const keep = (t: Token) => (t.ws.length > 0 ? ' ' : '');

/**
 * True if the token at `idx` (an operator) is in prefix position,
 * i.e. what precedes it cannot end an expression.
 */
export function isPrefixPosition(line: Token[], idx: number): boolean {
    const cur = line[idx];
    const next = line[idx + 1];
    // `?` glued to the following name is always the option type prefix: `[]?ability`, `:?agent`
    if (cur && cur.kind === 'op' && cur.text === '?' && next && next.ws === '' && (next.kind === 'ident' || next.kind === 'open' && next.text !== '(')) {
        return true;
    }
    const prev = line[idx - 1];
    if (!prev) return true;
    if (prev.kind === 'op') return !(prev.text === '?' && !isPrefixPosition(line, idx - 1));
    if (prev.kind === 'open' || prev.kind === 'attribute') return true;
    if (prev.kind === 'ident' && UNARY_AFTER_KEYWORD.has(prev.text)) return true;
    return false;
}

/**
 * Classifies a `:` token:
 * - qualifier: `(Assets:)Name`, `(/Verse.org/X:)Name`
 * - block: `class:`, `if (X):`, `else:`, or any `:` that ends the line
 * - annotation: `Name:type`, `Foo():void`, `for (X:Items)`
 */
export function colonKind(line: Token[], idx: number, partner: Map<Token, Token>): ColonKind {
    const next = line[idx + 1];
    if (next && next.kind === 'close' && next.text === ')') return 'qualifier';
    const rest = line.slice(idx + 1);
    if (rest.every((t) => t.kind === 'comment' || t.kind === 'blockComment')) return 'block';
    let k = idx - 1;
    while (k >= 0) {
        const t = line[k];
        if (t.kind === 'specifier') {
            k--;
            continue;
        }
        if (t.kind === 'close' && t.text === ')') {
            const open = partner.get(t);
            const openIdx = open ? line.indexOf(open) : -1;
            if (openIdx < 0) return 'annotation';
            k = openIdx - 1;
            continue;
        }
        break;
    }
    const head = line[k];
    if (head && head.kind === 'ident' && BLOCK_COLON_HEAD.has(head.text)) return 'block';
    return 'annotation';
}

/**
 * Decide the whitespace between `line[idx-1]` and `line[idx]`.
 */
export function separator(line: Token[], idx: number, ctx: SpacingContext): string {
    const a = line[idx - 1];
    const b = line[idx];
    const { options, partner, spacedBraces } = ctx;

    // Comments
    if (b.kind === 'comment') return b.ws.length > 0 && !b.ws.includes('\t') ? b.ws : ' ';
    if (b.kind === 'blockComment' || a.kind === 'blockComment') return keep(b);
    // Strings are glued to calls/constructions exactly as written
    // Closing brackets
    if (b.kind === 'close') {
        if (b.text === '}') {
            const open = partner.get(b);
            if (open === a) return '';
            return open && spacedBraces.has(open) ? ' ' : '';
        }
        return '';
    }
    if (a.kind === 'open') {
        if (a.text === '{' && spacedBraces.has(a)) return ' ';
        return '';
    }

    // Separators
    if (isOp(b, ',') || isOp(b, ';')) return '';
    if (isOp(a, ',') || isOp(a, ';')) return ' ';

    // Specifiers attach to what they modify
    if (b.kind === 'specifier') return '';
    if (a.kind === 'specifier') {
        if (b.kind === 'open' && (b.text === '(' || b.text === '[')) return '';
        if (b.kind === 'ident') return ' ';
    }

    // Colons
    if (isOp(b, ':')) {
        const kind = colonKind(line, idx, partner);
        if (kind !== 'annotation') return '';
        return options.typeAnnotationSpacing === 'spaced' ? ' ' : '';
    }
    if (isOp(a, ':')) {
        const kind = colonKind(line, idx - 1, partner);
        if (kind === 'qualifier') return '';
        if (kind === 'block') return ' ';
        // Anonymous parameter `(:float)` / `(A:int, :float)` has no name to separate from.
        const beforeColon = line[idx - 2];
        if (!beforeColon || beforeColon.kind === 'open' || isOp(beforeColon, ',')) return '';
        return options.typeAnnotationSpacing === 'spaced' ? ' ' : '';
    }

    // Member access, ranges and dot-space blocks keep their original form:
    // `X.Y` vs `spawn. F()` differ in meaning.
    if (isOp(a, '.') || isOp(b, '.') || isOp(a, '..') || isOp(b, '..')) return keep(b);

    // Option type / query operator
    if (isOp(b, '?')) {
        if (!isPrefixPosition(line, idx)) return ''; // X?
        if (a.kind === 'op' && ASSIGN_OPS.has(a.text)) return ' ';
        return keep(b);
    }
    if (isOp(a, '?')) {
        if (isPrefixPosition(line, idx - 1)) return ''; // ?agent
        if (b.kind === 'op' && (ASSIGN_OPS.has(b.text) || BINARY_OPS.has(b.text))) return ' ';
        if (isWord(b)) return ' ';
        return keep(b);
    }

    // Assignment, definition, comparison `=`, arrows
    if (b.kind === 'op' && ASSIGN_OPS.has(b.text)) return ' ';
    if (a.kind === 'op' && ASSIGN_OPS.has(a.text)) return ' ';

    // Arithmetic / comparison operators
    if (b.kind === 'op' && BINARY_OPS.has(b.text)) {
        const unary = (b.text === '-' || b.text === '+') && isPrefixPosition(line, idx);
        if (unary) return a.kind === 'ident' ? ' ' : keep(b);
        return options.operatorSpacing ? ' ' : keep(b);
    }
    if (a.kind === 'op' && BINARY_OPS.has(a.text)) {
        const unary = (a.text === '-' || a.text === '+') && isPrefixPosition(line, idx - 1);
        if (unary) return '';
        return options.operatorSpacing ? ' ' : keep(b);
    }

    // Opening brackets
    if (b.kind === 'open') {
        if (b.text === '(' && a.kind === 'ident' && SPACE_BEFORE_PAREN.has(a.text)) return ' ';
        if (b.text === '{' && a.kind === 'ident' && BLOCK_BRACE.has(a.text)) return ' ';
        return keep(b);
    }

    // Words
    if (isWord(a) && isWord(b)) return ' ';
    if (a.kind === 'close' && b.kind === 'ident' && SEPARATED_KEYWORDS.has(b.text)) return ' ';
    return keep(b);
}

/** Marks `{` tokens that open keyword blocks (`using { /X }`), which get inner spaces. */
export function collectSpacedBraces(line: Token[], into: Set<Token>): void {
    for (let i = 1; i < line.length; i++) {
        const t = line[i];
        const prev = line[i - 1];
        if (t.kind === 'open' && t.text === '{' && prev.kind === 'ident' && BLOCK_BRACE.has(prev.text)) into.add(t);
    }
}
