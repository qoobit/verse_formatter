import { Token } from './lexer';

/**
 * A logical line: the tokens between two newline tokens. Multi-line tokens
 * (block comments, strings) live inside a single logical line.
 */
export interface LogicalLine {
    tokens: Token[];
    /** Original leading whitespace. */
    indentText: string;
    /** Original indentation width with tabs expanded. */
    indentWidth: number;
    /** Zero-based physical line where this logical line starts / ends. */
    startLine: number;
    endLine: number;
    blank: boolean;
    /** Only comments on this line. */
    commentOnly: boolean;
    /** Starts inside an open bracket from an earlier line. */
    continuation: boolean;
    /** Normalized nesting depth (output indentation = depth * indentSize). */
    depth: number;
}

export function measureIndent(ws: string, tabSize: number): number {
    let w = 0;
    for (const c of ws) w = c === '\t' ? w + tabSize - (w % tabSize) : w + 1;
    return w;
}

/** Splits tokens into logical lines (newline tokens are dropped). */
export function splitLines(tokens: Token[], tabSize: number): LogicalLine[] {
    const lines: LogicalLine[] = [];
    let current: Token[] = [];
    let physical = 0;

    const flush = (endLine: number) => {
        const first = current[0];
        const indentText = first ? first.ws : '';
        lines.push({
            tokens: current,
            indentText,
            indentWidth: measureIndent(indentText, tabSize),
            startLine: first ? first.line : endLine,
            endLine,
            blank: current.length === 0,
            commentOnly: current.length > 0 && current.every((t) => t.kind === 'comment' || t.kind === 'blockComment'),
            continuation: false,
            depth: 0,
        });
        current = [];
    };

    for (const t of tokens) {
        if (t.kind === 'newline') {
            flush(t.line);
            physical = t.line + 1;
            continue;
        }
        current.push(t);
    }
    flush(physical);
    return lines;
}

/**
 * Assigns `depth` and `continuation` to every line.
 *
 * Ordinary lines keep their original block structure: indentation widths are
 * mapped onto a stack so that deeper → child, shallower → pop back to the
 * matching level. Only widths are normalized; a line is never re-parented.
 * Lines that start inside a bracket opened on an earlier line are indented one
 * level deeper than the line that opened the bracket.
 */
export function computeDepths(lines: LogicalLine[]): void {
    const root = new IndentTracker(0);
    root.widths = [0];
    const openStack: Array<{ depth: number; tracker: IndentTracker; afterOpener: boolean }> = [];

    for (const line of lines) {
        if (line.blank) {
            line.depth = 0;
            continue;
        }
        const first = line.tokens[0];
        if (openStack.length > 0) {
            line.continuation = true;
            const opener = openStack[openStack.length - 1];
            if (first.kind === 'close') line.depth = opener.depth;
            else {
                // Inside brackets, deeper indentation only nests after a block opener (`if:`, `F():void =`);
                // otherwise it is just alignment of list items and is flattened.
                line.depth = opener.tracker.place(line.indentWidth, !line.commentOnly, opener.afterOpener);
                if (!line.commentOnly) opener.afterOpener = endsWithBlockOpener(line.tokens);
            }
        } else {
            line.depth = root.place(line.indentWidth, !line.commentOnly);
        }

        for (const t of line.tokens) {
            if (t.kind === 'open') openStack.push({ depth: line.depth, tracker: new IndentTracker(line.depth + 1), afterOpener: false });
            else if (t.kind === 'close') openStack.pop();
        }
    }
}

/** Maps original indentation widths to normalized depths within one block context. */
class IndentTracker {
    widths: number[] | null = null;
    constructor(private readonly base: number) {}

    place(w: number, mutate: boolean, allowNest = true): number {
        const widths = this.widths;
        if (!widths) {
            if (mutate) this.widths = [w];
            return this.base;
        }
        if (!mutate) {
            // Comment-only lines: find a depth without disturbing the structure.
            if (w > widths[widths.length - 1]) return this.base + widths.length;
            let d = 0;
            for (let k = 0; k < widths.length; k++) if (widths[k] <= w) d = k;
            return this.base + d;
        }
        while (widths.length > 1 && w < widths[widths.length - 1]) widths.pop();
        if (w < widths[0]) widths[0] = w;
        else if (w > widths[widths.length - 1]) {
            if (allowNest) widths.push(w);
            else widths[widths.length - 1] = w;
        }
        return this.base + widths.length - 1;
    }
}

const OPENER_KEYWORDS = new Set(['then', 'else', 'do']);

/** Does the line end (ignoring comments) with something that starts an indented block? */
function endsWithBlockOpener(tokens: Token[]): boolean {
    for (let i = tokens.length - 1; i >= 0; i--) {
        const t = tokens[i];
        if (t.kind === 'comment' || t.kind === 'blockComment') continue;
        if (t.kind === 'op') return t.text === ':' || t.text === '=' || t.text === ':=' || t.text === '=>';
        return t.kind === 'ident' && OPENER_KEYWORDS.has(t.text);
    }
    return false;
}
