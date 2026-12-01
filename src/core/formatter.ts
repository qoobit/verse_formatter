import { LexError, matchBrackets, Token, tokenize } from './lexer';
import { computeDepths, LogicalLine, measureIndent, splitLines } from './lines';
import { FormatOptions, resolveFormatOptions } from './options';
import { collectSpacedBraces, separator, SpacingContext } from './rules/spacing';
import { removeEmptyClassParens, sortUsings, splitAttributes } from './rules/rewrites';
import { computeEdits, TextEditOffsets } from './diff';

export interface FormatResult {
    /** Formatted text (equal to the input when formatting was skipped). */
    text: string;
    /** Set when the input could not be formatted safely; `text` is then the input. */
    error?: string;
}

export function detectEol(text: string): '\r\n' | '\n' {
    let crlf = 0;
    let lf = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\n') {
            if (text[i - 1] === '\r') crlf++;
            else lf++;
        }
    }
    return crlf > lf ? '\r\n' : '\n';
}

interface Prepared {
    tokens: Token[];
    partner: Map<Token, Token>;
    lines: LogicalLine[];
}

/** Tokenize, match brackets, split lines and compute depths. Throws LexError. */
export function prepare(text: string, tabSize: number): Prepared {
    const tokens = tokenize(text);
    const pairs = matchBrackets(tokens);
    const partner = new Map<Token, Token>();
    pairs.forEach((v, k) => partner.set(tokens[k], tokens[v]));
    const lines = splitLines(tokens, tabSize);
    computeDepths(lines);
    return { tokens, partner, lines };
}

/** Format a whole Verse document. Never throws. */
export function formatVerse(input: string, partial?: Partial<FormatOptions>): FormatResult {
    const options = resolveFormatOptions(partial);
    try {
        const output = formatUnchecked(input, options);
        const problem = verify(input, output, options);
        if (problem) return { text: input, error: problem };
        return { text: output };
    } catch (e) {
        const msg = e instanceof LexError ? e.message : `Internal formatter error: ${(e as Error).message}`;
        return { text: input, error: msg };
    }
}

/**
 * Format and return minimal edits. If `range` (zero-based inclusive physical lines)
 * is given, only edits touching those lines are returned.
 */
export function formatEdits(
    input: string,
    partial?: Partial<FormatOptions>,
    range?: { startLine: number; endLine: number },
): { edits: TextEditOffsets[]; error?: string } {
    const result = formatVerse(input, partial);
    if (result.error) return { edits: [], error: result.error };
    let edits = computeEdits(input, result.text);
    if (range) {
        edits = edits.filter((e) => {
            const lastLine = Math.max(e.oldStartLine, e.oldEndLine - 1);
            return lastLine >= range.startLine && e.oldStartLine <= range.endLine;
        });
    }
    return { edits };
}

function formatUnchecked(input: string, options: FormatOptions): string {
    const hasBom = input.charCodeAt(0) === 0xfeff;
    const text = hasBom ? input.slice(1) : input;
    const eol = detectEol(text);
    const { partner, lines: originalLines } = prepare(text, options.tabSize);

    // Structural rewrites
    let lines: LogicalLine[] = [];
    for (const line of originalLines) {
        if (options.removeEmptyClassParens) removeEmptyClassParens(line);
        if (options.splitAttributes) lines.push(...splitAttributes(line, partner));
        else lines.push(line);
    }
    if (options.sortUsings) lines = sortUsings(lines);

    const spacedBraces = new Set<Token>();
    for (const line of lines) collectSpacedBraces(line.tokens, spacedBraces);
    const ctx: SpacingContext = { options, partner, spacedBraces };

    // Print
    const out: string[] = [];
    let blankRun = 0;
    for (const line of lines) {
        if (line.blank) {
            blankRun++;
            continue;
        }
        if (out.length > 0) {
            for (let k = 0; k < Math.min(blankRun, options.maxBlankLines); k++) out.push('');
        }
        blankRun = 0;
        out.push(printLine(line, ctx, eol));
    }

    let result = out.join(eol);
    const endsWithNewline = /\n\s*$/.test(text) || text.length === 0;
    if (out.length > 0 && (options.finalNewline || endsWithNewline)) result += eol;
    return (hasBom ? '﻿' : '') + result;
}

function printLine(line: LogicalLine, ctx: SpacingContext, eol: string): string {
    const { options } = ctx;
    const indentWidth = line.depth * options.indentSize;
    const delta = indentWidth - line.indentWidth;
    let s = ' '.repeat(indentWidth);
    line.tokens.forEach((t, i) => {
        if (i > 0) s += separator(line.tokens, i, ctx);
        s += tokenText(t, delta, options, eol);
    });
    return s;
}

/** Token text, re-indenting the inner lines of multi-line comments. */
function tokenText(t: Token, delta: number, options: FormatOptions, eol: string): string {
    if (t.kind === 'comment') return options.trimTrailingWhitespace ? t.text.trimEnd() : t.text;
    if (t.kind !== 'blockComment' || !t.text.includes('\n')) return t.text;
    const parts = t.text.split(/\r?\n/);
    const shifted = parts.map((p, idx) => {
        let line = p;
        if (idx > 0 && line.trim() !== '') {
            if (delta > 0) line = ' '.repeat(delta) + line;
            else if (delta < 0) line = removeIndent(line, -delta, options.tabSize);
        }
        return options.trimTrailingWhitespace ? line.trimEnd() : line;
    });
    return shifted.join(eol);
}

function removeIndent(line: string, amount: number, tabSize: number): string {
    const m = /^[ \t]*/.exec(line)![0];
    const width = measureIndent(m, tabSize);
    const newWidth = Math.max(0, width - amount);
    return ' '.repeat(newWidth) + line.slice(m.length);
}

/** Normalized token fingerprint used to check that formatting kept the program intact. */
function fingerprint(t: Token): string {
    if (t.kind === 'blockComment' || t.kind === 'comment') return t.kind + ':' + t.text.replace(/\s+/g, '');
    return t.kind + ':' + t.text;
}

/**
 * Safety net: the output must lex cleanly, contain the same tokens as the
 * (rewritten) input, and re-format to itself.
 */
function verify(input: string, output: string, options: FormatOptions): string | undefined {
    if (input === output) return undefined;
    const before = expectedTokens(input, options);
    let after: Token[];
    try {
        after = tokenize(output.charCodeAt(0) === 0xfeff ? output.slice(1) : output);
        matchBrackets(after);
    } catch (e) {
        return `Formatter produced invalid output (${(e as Error).message}); no changes applied.`;
    }
    const a = before.map(fingerprint);
    const b = after.filter((t) => t.kind !== 'newline').map(fingerprint);
    if (a.length !== b.length || a.some((x, i) => x !== b[i])) {
        const i = a.findIndex((x, k) => x !== b[k]);
        return `Formatter safety check failed near token ${i} ('${a[i] ?? ''}' vs '${b[i] ?? ''}'); no changes applied.`;
    }
    const again = formatUnchecked(output, options);
    if (again !== output) return 'Formatter output is not stable; no changes applied.';
    return undefined;
}

/** Tokens of the input after structural rewrites, in output order. */
function expectedTokens(input: string, options: FormatOptions): Token[] {
    const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
    const { partner, lines: originalLines } = prepare(text, options.tabSize);
    let lines: LogicalLine[] = [];
    for (const line of originalLines) {
        if (options.removeEmptyClassParens) removeEmptyClassParens(line);
        if (options.splitAttributes) lines.push(...splitAttributes(line, partner));
        else lines.push(line);
    }
    if (options.sortUsings) lines = sortUsings(lines);
    return lines.flatMap((l) => l.tokens);
}
