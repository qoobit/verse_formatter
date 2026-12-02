import { Token } from '../lexer';
import { LogicalLine } from '../lines';
import { prepare, detectEol } from '../formatter';
import { Severity } from '../options';
import { attributeEnd } from '../rules/rewrites';
import { colonKind } from '../rules/spacing';
import { isPascalCase, isSnakeCase, toPascalCase, toSnakeCase } from './case';
import { RULES } from './rules';
import { looksLikeParams, splitItems } from '../syntax';
import { analyzeImports, ImportContext } from '../imports/analyze';
import { insertUsings } from '../imports/apply';
import { computeEdits } from '../diff';

export { RULES } from './rules';

export interface Position {
    line: number;
    character: number;
}
export interface Range {
    start: Position;
    end: Position;
}
export interface LintFix {
    title: string;
    edits: Array<{ range: Range; newText: string }>;
}
export interface LintDiagnostic {
    code: string;
    severity: Exclude<Severity, 'off'>;
    message: string;
    range: Range;
    fixes?: LintFix[];
    /** Code that does nothing (shown faded, e.g. an unused `using`). */
    unnecessary?: boolean;
}
export interface LintOptions {
    indentSize?: number;
    tabSize?: number;
    rules?: Record<string, Severity>;
    /** Symbols from the UEFN digests; enables the import rules (QV301–QV303). */
    imports?: ImportContext;
}

/** Words that are never declared names. */
const KEYWORDS = new Set([
    'using', 'var', 'set', 'if', 'then', 'else', 'for', 'do', 'loop', 'break', 'return', 'yield', 'case', 'block',
    'spawn', 'sync', 'race', 'rush', 'branch', 'defer', 'class', 'struct', 'interface', 'module', 'enum', 'type',
    'where', 'and', 'or', 'not', 'true', 'false', 'self', 'Self', 'super', 'external', 'array', 'map', 'option',
    'tuple', 'logic', 'int', 'float', 'string', 'char', 'void', 'any', 'comparable', 'until', 'while', 'profile',
    'continue', 'in', 'of', 'at', 'with', 'is', 'to', 'subtype', 'castable_subtype', 'concrete_subtype', 'false',
    'operator', 'prefix', 'postfix', 'scoped', 'live',
]);

const TYPE_KINDS = new Set(['class', 'struct', 'interface', 'enum', 'type']);
/** A parameter annotated with one of these is a type parameter: `t:type`, `x:subtype(base)`. */
const TYPE_PARAM_TYPES = new Set(['type', 'subtype', 'concrete_subtype', 'castable_subtype']);
const EVENT_TYPES = new Set(['event', 'listenable', 'subscribable', 'sticky_event', 'signalable', 'awaitable']);
const DOT_SPACE_HEADS = new Set(['spawn', 'using', 'block', 'branch', 'defer', 'sync', 'race', 'rush', 'loop', 'then', 'else', 'do']);

const isComment = (t: Token) => t.kind === 'comment' || t.kind === 'blockComment';
const isOp = (t: Token | undefined, text: string) => !!t && t.kind === 'op' && t.text === text;
const isOpen = (t: Token | undefined, text: string) => !!t && t.kind === 'open' && t.text === text;
const isIdent = (t: Token | undefined, text?: string) => !!t && t.kind === 'ident' && (text === undefined || t.text === text);

function tokenRange(t: Token): Range {
    const lines = t.text.split('\n');
    const end =
        lines.length === 1
            ? { line: t.line, character: t.col + t.text.length }
            : { line: t.line + lines.length - 1, character: lines[lines.length - 1].replace(/\r$/, '').length };
    return { start: { line: t.line, character: t.col }, end };
}

function tokenEnd(t: Token): Position {
    return tokenRange(t).end;
}

type Kind = 'type' | 'typeParam' | 'value' | 'enumValue';

interface Declaration {
    token: Token;
    kind: Kind;
    /** Enum name for enum values. */
    enumName?: string;
    /** Specifiers attached to the name, e.g. ['<suspends>']. */
    specs?: string[];
}

/**
 * Lint a Verse document. Never throws; returns no diagnostics if the document
 * cannot be tokenized (the Verse compiler reports those errors).
 */
export function lintVerse(text: string, options: LintOptions = {}): LintDiagnostic[] {
    const indentSize = options.indentSize ?? 4;
    const tabSize = options.tabSize ?? 4;
    const severityOf = (code: string): Severity => options.rules?.[code] ?? RULES[code]?.defaultSeverity ?? 'off';

    const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    let prepared: ReturnType<typeof prepare>;
    try {
        prepared = prepare(body, tabSize);
    } catch {
        return [];
    }
    const { tokens, partner, lines } = prepared;
    const eol = detectEol(body);
    const diags: LintDiagnostic[] = [];
    const report = (code: string, range: Range, message: string, fixes?: LintFix[], unnecessary?: boolean) => {
        const sev = severityOf(code);
        if (sev === 'off') return;
        diags.push({ code, severity: sev, message: `${message} (${code})`, range, fixes, unnecessary });
    };

    const renameFix = (name: string, to: string): LintFix => ({
        title: `Rename '${name}' to '${to}' in this file (other files are not updated)`,
        edits: occurrences(tokens, name).map((range) => ({ range, newText: to })),
    });

    const declarations: Declaration[] = [];
    const subscribedHandlers: Token[] = [];

    lines.forEach((line, lineIndex) => {
        if (line.blank) return;
        const code = line.tokens.filter((t) => !isComment(t));

        // ---- QV201 indentation
        if (!line.continuation && line.startLine === line.endLine) {
            if (line.indentText.includes('\t') || line.indentWidth !== line.depth * indentSize) {
                const first = line.tokens[0];
                report(
                    'QV201',
                    { start: { line: first.line, character: 0 }, end: { line: first.line, character: first.col } },
                    `Indentation should be ${line.depth * indentSize} spaces. Run Format Document to fix.`,
                );
            }
        }
        if (code.length === 0) return;

        // ---- QV202 dot-space blocks: spawn. F()
        for (let i = 1; i < code.length; i++) {
            const dot = code[i];
            const head = code[i - 1];
            const next = code[i + 1];
            if (isOp(dot, '.') && next && next.ws !== '' && isIdent(head) && DOT_SPACE_HEADS.has(head.text) && dot.ws === '') {
                const last = code[code.length - 1];
                report('QV202', tokenRange(dot), `Use braces instead of the dot-space form: '${head.text} { ... }'.`, [
                    {
                        title: `Convert to '${head.text} { ... }'`,
                        edits: [
                            { range: { start: tokenRange(head).end, end: tokenRange(next).start }, newText: ' { ' },
                            { range: { start: tokenEnd(last), end: tokenEnd(last) }, newText: ' }' },
                        ],
                    },
                ]);
            }
        }

        // ---- QV204 attribute on the same line as a declaration
        if (!line.continuation && code[0].kind === 'attribute' && line.startLine === line.endLine) {
            let i = 0;
            while (i < code.length && code[i].kind === 'attribute') {
                const end = attributeEnd(code, i, partner);
                if (end < 0) break;
                i = end;
            }
            if (i > 0 && i < code.length) {
                const rest = code[i];
                const indent = ' '.repeat(line.depth * indentSize);
                report('QV204', tokenRange(code[0]), 'Put each attribute on its own line.', [
                    {
                        title: 'Move declaration to its own line',
                        edits: [
                            {
                                range: { start: tokenRange(code[i - 1]).end, end: tokenRange(rest).start },
                                newText: eol + indent,
                            },
                        ],
                    },
                ]);
            }
        }

        // ---- QV203 class():
        for (let i = 1; i < code.length; i++) {
            if (!isIdent(code[i], 'class') || !isOp(code[i - 1], ':=')) continue;
            let k = i + 1;
            while (code[k] && code[k].kind === 'specifier') k++;
            if (isOpen(code[k], '(') && code[k + 1]?.kind === 'close' && code[k + 1].ws === '') {
                report('QV203', { start: tokenRange(code[k]).start, end: tokenRange(code[k + 1]).end }, "Don't use () on a class that does not inherit.", [
                    {
                        title: 'Remove ()',
                        edits: [{ range: { start: tokenRange(code[k]).start, end: tokenRange(code[k + 1]).end }, newText: '' }],
                    },
                ]);
            }
        }

        // ---- QV205 too many conditions in a single-line if (...)
        for (let i = 0; i < code.length - 1; i++) {
            if (!isIdent(code[i], 'if') || !isOpen(code[i + 1], '(')) continue;
            const close = partner.get(code[i + 1]);
            const items = close ? splitItems(code, i + 1, code.indexOf(close), partner) : [];
            if (items.length > 3) {
                report('QV205', tokenRange(code[i]), `This if has ${items.length} conditions; use the multi-line 'if:' / 'then:' form or a <decides> function.`);
            }
        }

        // ---- Subscribe(Handler)
        for (let i = 2; i < code.length - 2; i++) {
            if (
                isIdent(code[i], 'Subscribe') && isOp(code[i - 1], '.') && isOpen(code[i + 1], '(') &&
                code[i + 2].kind === 'ident' && code[i + 3]?.kind === 'close'
            ) {
                subscribedHandlers.push(code[i + 2]);
            }
        }

        // ---- Declarations
        collectBindings(code, partner, declarations);
        if (!line.continuation) collectStatementDeclarations(code, line, lineIndex, lines, partner, declarations, report);
    });

    // ---- Naming checks
    const seen = new Set<Token>();
    for (const d of declarations) {
        if (seen.has(d.token)) continue;
        seen.add(d.token);
        const name = d.token.text;
        if (name.startsWith('_') || name.includes("'")) continue;
        const range = tokenRange(d.token);

        if (d.kind === 'type' || d.kind === 'typeParam') {
            if (!isSnakeCase(name)) {
                const to = toSnakeCase(name);
                report('QV101', range, `Type name '${name}' should be lower_snake_case ('${to}').`, [renameFix(name, to)]);
            }
            const suffix = d.kind === 'type' ? /_(type|class)$/.exec(name) : /_t$/.exec(name);
            if (suffix && name.length > suffix[0].length) {
                const to = name.slice(0, -suffix[0].length);
                report('QV103', range, `Don't decorate type names with '${suffix[0]}'.`, [renameFix(name, to)]);
            }
        } else {
            if (!isPascalCase(name)) {
                const to = toPascalCase(name);
                if (to && to !== name) report('QV102', range, `Name '${name}' should be PascalCase ('${to}').`, [renameFix(name, to)]);
            }
            if (d.kind === 'enumValue' && d.enumName) {
                const prefix = d.enumName.replace(/_/g, '').toLowerCase();
                const m = /^([A-Za-z0-9]+)_/.exec(name);
                if (m && m[1].replace(/_/g, '').toLowerCase() === prefix) {
                    const to = toPascalCase(name.slice(m[0].length));
                    report('QV107', range, `Enum value '${name}' repeats the enum name as a prefix.`, [renameFix(name, to)]);
                }
            }
            if (d.specs?.includes('<suspends>') && /.Async$/.test(name)) {
                const to = name.slice(0, -'Async'.length);
                report('QV104', range, `Don't add 'Async' to <suspends> function names.`, [renameFix(name, to)]);
            }
        }
    }

    for (const h of subscribedHandlers) {
        if (!/^On[A-Z0-9]/.test(h.text)) {
            report('QV105', tokenRange(h), `Event handler '${h.text}' should start with 'On'.`);
        }
    }

    if (options.imports) {
        const analysis = analyzeImports(body, options.imports);
        const addFix = (path: string): LintFix => ({ title: `Add 'using { ${path} }'`, edits: textEdits(body, insertUsings(body, [path])) });
        for (const m of analysis.missing) {
            const fix = addFix(m.path);
            for (const { name, token } of m.names) {
                report('QV301', tokenRange(token), `'${name}' is defined in ${m.path}, which is not imported.`, [fix]);
            }
        }
        for (const a of analysis.ambiguous) {
            report(
                'QV302',
                tokenRange(a.token),
                `'${a.name}' is defined in several modules that are not imported: ${a.candidates.join(', ')}.`,
                a.candidates.map(addFix),
            );
        }
        for (const u of analysis.unused) {
            const range = { start: { line: u.line, character: 0 }, end: { line: u.line + 1, character: 0 } };
            report(
                'QV303',
                { start: { line: u.line, character: 0 }, end: tokenEnd(u.token) },
                `Nothing from ${u.path} is used in this file.`,
                [{ title: `Remove 'using { ${u.path} }'`, edits: [{ range, newText: '' }] }],
                true,
            );
        }
    }

    return applySuppressions(diags, tokens);
}

/** Edits that turn `before` into `after`, as line/character ranges in `before`. */
function textEdits(before: string, after: string): LintFix['edits'] {
    const starts = [0];
    for (let i = 0; i < before.length; i++) if (before.charCodeAt(i) === 10) starts.push(i + 1);
    const pos = (offset: number): Position => {
        let lo = 0;
        let hi = starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (starts[mid] <= offset) lo = mid;
            else hi = mid - 1;
        }
        return { line: lo, character: offset - starts[lo] };
    };
    return computeEdits(before, after).map((e) => ({ range: { start: pos(e.startOffset), end: pos(e.endOffset) }, newText: e.newText }));
}

/** Bindings inside `if (...)`, `for (...)`: `X := Foo[]`, `X : Items`, `K -> V : Map`. */
function collectBindings(code: Token[], partner: Map<Token, Token>, out: Declaration[]) {
    for (let i = 0; i < code.length - 1; i++) {
        if (!(isIdent(code[i], 'if') || isIdent(code[i], 'for')) || !isOpen(code[i + 1], '(')) continue;
        const close = partner.get(code[i + 1]);
        const ci = close ? code.indexOf(close) : -1;
        if (ci < 0) continue;
        for (const item of splitItems(code, i + 1, ci, partner)) {
            if (item[0]?.kind !== 'ident' || KEYWORDS.has(item[0].text)) continue;
            if (isOp(item[1], ':=') || isOp(item[1], ':')) out.push({ token: item[0], kind: 'value' });
            else if (isOp(item[1], '->') && item[2]?.kind === 'ident' && isOp(item[3], ':')) {
                out.push({ token: item[0], kind: 'value' }, { token: item[2], kind: 'value' });
            }
        }
    }
}

/**
 * Parameters of a function: `(A:int, ?B:float = 1.0, (C:x, D:y) where t:type, u:type)`.
 * Items after a `where` are type parameters.
 */
function collectParams(code: Token[], openIdx: number, closeIdx: number, partner: Map<Token, Token>, out: Declaration[]) {
    let inWhere = false;
    for (const item of splitItems(code, openIdx, closeIdx, partner)) {
        const w = item.findIndex((t) => isIdent(t, 'where'));
        const head = w >= 0 ? item.slice(0, w) : item;
        if (inWhere) {
            if (head[0]?.kind === 'ident' && isOp(head[1], ':')) out.push({ token: head[0], kind: 'typeParam' });
        } else {
            let k = 0;
            if (isOp(head[k], '?')) k++;
            // qualifier: (local:)Name
            if (isOpen(head[k], '(') && isOp(head[k + 2], ':') && head[k + 3]?.kind === 'close' && head[k + 3].ws === '') k += 4;
            const first = head[k];
            if (first && first.kind === 'open' && first.text === '(') {
                const close = partner.get(first);
                const ci = close ? head.indexOf(close) : -1;
                if (ci > 0) collectParams(head, k, ci, partner, out); // nested tuple parameter
            } else if (first && first.kind === 'ident' && !KEYWORDS.has(first.text) && isOp(head[k + 1], ':')) {
                const typeTok = head[k + 2];
                // `t:type` / `t:subtype(x)` are type parameters; `F:type {_(:int):void}` is a function value
                const isTypeParam =
                    typeTok?.kind === 'ident' && TYPE_PARAM_TYPES.has(typeTok.text) && !isOpen(head[k + 3], '{');
                out.push({ token: first, kind: isTypeParam ? 'typeParam' : 'value' });
            }
        }
        if (w >= 0) {
            inWhere = true;
            const clause = item.slice(w + 1);
            if (clause[0]?.kind === 'ident' && isOp(clause[1], ':')) out.push({ token: clause[0], kind: 'typeParam' });
        }
    }
}

/** Is the right-hand side of `name := ...` purely a type expression (a type alias)? */
function looksLikeTypeExpression(rhs: Token[]): boolean {
    if (rhs.length === 0) return false;
    return rhs.every(
        (t) =>
            (t.kind === 'ident' && /^[a-z_]/.test(t.text)) ||
            t.kind === 'path' ||
            (t.kind === 'open' && t.text !== '{') ||
            (t.kind === 'close' && t.text !== '}') ||
            isOp(t, '?') || isOp(t, ',') || isOp(t, ':') || isOp(t, '->'),
    );
}

function collectStatementDeclarations(
    code: Token[],
    line: LogicalLine,
    lineIndex: number,
    lines: LogicalLine[],
    partner: Map<Token, Token>,
    out: Declaration[],
    report: (code: string, range: Range, message: string, fixes?: LintFix[]) => void,
) {
    let p = 0;
    // attributes
    while (p < code.length && code[p].kind === 'attribute') {
        const end = attributeEnd(code, p, partner);
        if (end < 0) return;
        p = end;
    }
    // var / var<private>
    if (isIdent(code[p], 'var')) {
        p++;
        while (code[p] && code[p].kind === 'specifier') p++;
    }
    // qualifier (Scope:)
    if (isOpen(code[p], '(') && isOp(code[p + 2], ':') && code[p + 3]?.kind === 'close' && code[p + 3].ws === '') p += 4;

    // extension method: (Recv:type).Name(...)
    if (isOpen(code[p], '(')) {
        const close = partner.get(code[p]);
        const ci = close ? code.indexOf(close, p) : -1;
        if (ci > 0 && isOp(code[ci + 1], '.') && code[ci + 2]?.kind === 'ident' && looksLikeParams(code, p, ci, partner)) {
            collectParams(code, p, ci, partner, out);
            p = ci + 2;
        } else {
            return;
        }
    }

    const nameTok = code[p];
    if (!nameTok || nameTok.kind !== 'ident' || KEYWORDS.has(nameTok.text)) return;
    let q = p + 1;
    const specs: string[] = [];
    while (code[q] && code[q].kind === 'specifier') specs.push(code[q++].text);

    // Function definition: Name<specs>(params)<effects>:type = ... | Name(params) := ...
    if (isOpen(code[q], '(') && code[q].ws === '') {
        const close = partner.get(code[q]);
        const ci = close ? code.indexOf(close, q) : -1;
        if (ci < 0) return;
        let r = ci + 1;
        const effects: string[] = [];
        while (code[r] && code[r].kind === 'specifier') effects.push(code[r++].text);
        const isDef =
            (isOp(code[r], ':') && colonKind(code, r, partner) === 'annotation') ||
            ((isOp(code[r], '=') || isOp(code[r], ':=')) && looksLikeParams(code, q, ci, partner) && ci > q + 1);
        if (!isDef) return;
        if (specs.includes('<override>')) return; // name is dictated by the parent
        const before = out.length;
        collectParams(code, q, ci, partner, out);
        const params = out.slice(before);
        // `my_type(t:type) := ...` defines a parametric type
        const parametricType = isOp(code[r], ':=') && params.length > 0 && params.every((d) => d.kind === 'typeParam');
        out.push({ token: nameTok, kind: parametricType ? 'type' : 'value', specs: [...specs, ...effects] });
        checkMixedReturns(code, r, line, lineIndex, lines, nameTok, report);
        return;
    }

    if (specs.includes('<override>')) return;

    // Typed declaration: Name:type [= value]
    if (isOp(code[q], ':')) {
        if (colonKind(code, q, partner) !== 'annotation') return;
        out.push({ token: nameTok, kind: 'value', specs });
        // QV105: event fields end with Event
        const typeTok = code[q + 1];
        if (typeTok && typeTok.kind === 'ident' && EVENT_TYPES.has(typeTok.text) && !/Event$/.test(nameTok.text)) {
            report('QV105', tokenRange(nameTok), `Event '${nameTok.text}' should end with 'Event'.`);
        }
        return;
    }

    // Definition: Name := ...
    if (isOp(code[q], ':=')) {
        let r = q + 1;
        const kindTok = code[r];
        if (kindTok && kindTok.kind === 'ident' && (TYPE_KINDS.has(kindTok.text) || kindTok.text === 'module')) {
            if (kindTok.text === 'module') {
                out.push({ token: nameTok, kind: 'value', specs });
                return;
            }
            out.push({ token: nameTok, kind: 'type', specs });
            if (kindTok.text === 'interface') checkInterfaceName(nameTok, report);
            if (kindTok.text === 'enum') {
                r++;
                while (code[r] && code[r].kind === 'specifier') r++;
                if (isOpen(code[r], '{')) {
                    const close = partner.get(code[r]);
                    const ci = close ? code.indexOf(close, r) : -1;
                    for (const item of ci > 0 ? splitItems(code, r, ci, partner) : []) {
                        if (item[0]?.kind === 'ident') out.push({ token: item[0], kind: 'enumValue', enumName: nameTok.text });
                    }
                } else if (isOp(code[r], ':')) {
                    for (let k = lineIndex + 1; k < lines.length; k++) {
                        const l = lines[k];
                        if (l.blank || l.commentOnly) continue;
                        if (l.depth <= line.depth) break;
                        for (const t of l.tokens) {
                            if (t.kind === 'ident') out.push({ token: t, kind: 'enumValue', enumName: nameTok.text });
                        }
                    }
                }
            }
            return;
        }
        const rhs = code.slice(q + 1).filter((t) => !isComment(t));
        if (looksLikeTypeExpression(rhs)) return; // type alias or ambiguous
        out.push({ token: nameTok, kind: 'value', specs });
    }
}

function checkInterfaceName(nameTok: Token, report: (code: string, range: Range, message: string) => void) {
    if (!/(able|ible|ive|ing|ed|_interface)$/.test(nameTok.text)) {
        report('QV106', tokenRange(nameTok), `Interface '${nameTok.text}' should be an adjective (e.g. 'printable') or end with '_interface'.`);
    }
}

/** QV206: a function that mixes explicit `return` with an implicit final expression. */
function checkMixedReturns(
    code: Token[],
    afterParamsIdx: number,
    line: LogicalLine,
    lineIndex: number,
    lines: LogicalLine[],
    nameTok: Token,
    report: (code: string, range: Range, message: string) => void,
) {
    // return type
    const colon = code[afterParamsIdx];
    if (!isOp(colon, ':')) return;
    const typeTok = code[afterParamsIdx + 1];
    if (!typeTok || isIdent(typeTok, 'void')) return;
    // body must be an indented block (line ends with '=')
    if (!isOp(code[code.length - 1], '=')) return;

    const body: LogicalLine[] = [];
    for (let k = lineIndex + 1; k < lines.length; k++) {
        const l = lines[k];
        if (l.blank || l.commentOnly) continue;
        if (l.depth <= line.depth) break;
        body.push(l);
    }
    if (body.length === 0) return;
    const hasReturn = body.some((l) => l.tokens.some((t) => isIdent(t, 'return')));
    if (!hasReturn) return;
    const top = body.filter((l) => l.depth === line.depth + 1 && !l.continuation);
    const last = top[top.length - 1];
    if (!last) return;
    const head = last.tokens[0];
    // Control-flow blocks may end in explicit returns on every path; we can't tell cheaply.
    if (isIdent(head) && ['return', 'if', 'else', 'case', 'for', 'loop', 'block', 'race', 'sync', 'rush', 'branch', 'spawn'].includes(head.text)) return;
    report('QV206', tokenRange(nameTok), `'${nameTok.text}' uses 'return' but also ends with an implicit result; make all returns explicit.`);
}

/** Every occurrence of `name` as an identifier, including inside string interpolations. */
function occurrences(tokens: Token[], name: string): Range[] {
    const out: Range[] = [];
    const re = new RegExp(`(?<![A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`, 'g');
    for (const t of tokens) {
        if (t.kind === 'ident' && t.text === name) out.push(tokenRange(t));
        else if (t.kind === 'string' && t.interps && !t.text.includes('\n')) {
            for (const [s, e] of t.interps) {
                const body = t.text.slice(s, e);
                re.lastIndex = 0;
                let m: RegExpExecArray | null;
                while ((m = re.exec(body))) {
                    const ch = t.col + s + m.index;
                    out.push({ start: { line: t.line, character: ch }, end: { line: t.line, character: ch + name.length } });
                }
            }
        }
    }
    return out;
}

/**
 * Suppression comments:
 *   # qv-disable QV102, QV105        whole file
 *   # qv-disable-next-line QV102     next line (all rules if none listed)
 *   X := 1 # qv-disable-line QV102   same line
 */
function applySuppressions(diags: LintDiagnostic[], tokens: Token[]): LintDiagnostic[] {
    const fileWide = new Set<string>();
    let fileAll = false;
    const perLine = new Map<number, Set<string> | 'all'>();
    const add = (line: number, codes: string[]) => {
        if (codes.length === 0) perLine.set(line, 'all');
        else {
            const cur = perLine.get(line);
            if (cur === 'all') return;
            const set = cur ?? new Set<string>();
            codes.forEach((c) => set.add(c));
            perLine.set(line, set);
        }
    };
    for (const t of tokens) {
        if (t.kind !== 'comment') continue;
        const m = /^#\s*qv-disable(-next-line|-line)?\b(.*)$/.exec(t.text.trim());
        if (!m) continue;
        const codes = (m[2].match(/QV\d{3}/g) ?? []).map((c) => c.toUpperCase());
        if (m[1] === '-next-line') add(t.line + 1, codes);
        else if (m[1] === '-line') add(t.line, codes);
        else if (codes.length === 0) fileAll = true;
        else codes.forEach((c) => fileWide.add(c));
    }
    if (fileAll) return [];
    return diags.filter((d) => {
        if (fileWide.has(d.code)) return false;
        const s = perLine.get(d.range.start.line);
        if (s === 'all') return false;
        if (s && s.has(d.code)) return false;
        return true;
    });
}
