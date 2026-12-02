import { LexError, matchBrackets, Token, tokenize } from './lexer';
import { computeDepths, LogicalLine, measureIndent, splitLines } from './lines';
import { FormatOptions, resolveFormatOptions } from './options';
import { collectSpacedBraces, separator, SpacingContext } from './rules/spacing';
import { attributeEnd, removeEmptyClassParens, sortUsings, splitAttributes } from './rules/rewrites';
import { computeEdits, TextEditOffsets } from './diff';
import { isFunctionDefinition } from './syntax';
import { analyzeImports, ImportContext } from './imports/analyze';
import { insertUsings } from './imports/apply';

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

/**
 * Format a whole Verse document. Never throws.
 *
 * With an import context and `addMissingImports` on, missing `using` statements are added
 * first, as a separate text pass, and the result is then formatted (so `sortUsings` orders them).
 */
export function formatVerse(input: string, partial?: Partial<FormatOptions>, imports?: ImportContext): FormatResult {
    const options = resolveFormatOptions(partial);
    try {
        const source = imports && options.addMissingImports ? addMissingImports(input, imports) : input;
        const output = formatUnchecked(source, options);
        const problem = verify(source, output, options);
        if (problem) return { text: input, error: problem };
        return { text: output };
    } catch (e) {
        const msg = e instanceof LexError ? e.message : `Internal formatter error: ${(e as Error).message}`;
        return { text: input, error: msg };
    }
}

/** Returns `input` with `using` statements added for every missing import that has a single candidate module. */
export function addMissingImports(input: string, imports: ImportContext): string {
    const { missing } = analyzeImports(input, imports);
    return insertUsings(input, missing.map((m) => m.path));
}

/**
 * Format and return minimal edits. If `range` (zero-based inclusive physical lines)
 * is given, only edits touching those lines are returned, and imports are not added.
 */
export function formatEdits(
    input: string,
    partial?: Partial<FormatOptions>,
    range?: { startLine: number; endLine: number },
    imports?: ImportContext,
): { edits: TextEditOffsets[]; error?: string } {
    const result = formatVerse(input, partial, range ? undefined : imports);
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

    const minBlankBefore = blockSeparation(lines, partner, options);

    // Print
    const out: string[] = [];
    let blankRun = 0;
    lines.forEach((line, i) => {
        if (line.blank) {
            blankRun++;
            return;
        }
        if (out.length > 0) {
            const blanks = Math.max(Math.min(blankRun, options.maxBlankLines), minBlankBefore.get(i) ?? 0);
            for (let k = 0; k < blanks; k++) out.push('');
        }
        blankRun = 0;
        out.push(printLine(line, ctx, eol));
    });

    let result = out.join(eol);
    const endsWithNewline = /\n\s*$/.test(text) || text.length === 0;
    if (out.length > 0 && (options.finalNewline || endsWithNewline)) result += eol;
    return (hasBom ? '﻿' : '') + result;
}

/**
 * Blank-line separation preferences (`blankLinesBetweenFunctions`,
 * `blankLinesBetweenAttributedVariables`). Returns a map from line index to the minimum
 * number of blank lines that must precede it.
 *
 * A separated statement (a function definition, or a variable with attributes) is kept
 * apart from the sibling statements before and after it. Doc comments and attribute lines
 * directly above it stay attached, and nothing is inserted right after a block header.
 */
function blockSeparation(lines: LogicalLine[], partner: Map<Token, Token>, options: FormatOptions): Map<number, number> {
    const result = new Map<number, number>();
    const fnCount = options.blankLinesBetweenFunctions;
    const varCount = options.blankLinesBetweenAttributedVariables;
    if (fnCount <= 0 && varCount <= 0) return result;

    const codeOf = (l: LogicalLine) => l.tokens.filter((t) => t.kind !== 'comment' && t.kind !== 'blockComment');
    /** Attribute-only line: `@editable`, `@available {X := 1}`. */
    const isAttributeLine = (l: LogicalLine) => {
        const code = codeOf(l);
        let k = 0;
        while (k < code.length && code[k].kind === 'attribute') {
            k = attributeEnd(code, k, partner);
            if (k < 0) return false;
        }
        return code.length > 0 && k === code.length;
    };
    /** Comment-only and attribute-only lines belong to the statement that follows. */
    const isLeading = (l: LogicalLine) => l.commentOnly || isAttributeLine(l);
    const require = (index: number, count: number) => result.set(index, Math.max(result.get(index) ?? 0, count));

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.blank || line.continuation || isLeading(line)) continue;
        const depth = line.depth;

        // Leading doc comments / attributes directly above (no blank line between)
        let start = i;
        while (start > 0) {
            const prev = lines[start - 1];
            if (prev.blank || prev.continuation || prev.depth !== depth || !isLeading(prev)) break;
            start--;
        }

        let count = 0;
        if (isFunctionDefinition(line.tokens, partner)) count = fnCount;
        else {
            const hasAttributes =
                codeOf(line)[0]?.kind === 'attribute' || lines.slice(start, i).some((l) => isAttributeLine(l));
            if (hasAttributes) count = varCount;
        }
        if (count <= 0) continue;

        // Separate from the previous sibling, unless this is the first thing in the block.
        let p = start - 1;
        while (p >= 0 && lines[p].blank) p--;
        if (p >= 0 && lines[p].depth >= depth) require(start, count);

        // Separate from the next sibling. The statement ends at the next code line at this depth
        // or shallower; comment lines are skipped because their indentation does not end a block.
        let q = i + 1;
        while (q < lines.length && (lines[q].blank || lines[q].continuation || lines[q].commentOnly || lines[q].depth > depth)) q++;
        if (q < lines.length && lines[q].depth === depth) {
            // Comments/attributes directly above the next statement belong to it: the blank goes before them.
            let target = q;
            while (target > i + 1 && !lines[target - 1].blank && lines[target - 1].depth === depth && isLeading(lines[target - 1])) target--;
            require(target, count);
        }
    }
    return result;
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
