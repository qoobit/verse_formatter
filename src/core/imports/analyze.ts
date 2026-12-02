/**
 * Finds which `using { /Path }` statements a Verse file is missing, and which it does not need,
 * from tokens alone (no compiler). Works on files that do not compile yet, as long as they tokenize.
 */
import { Token, tokenize } from '../lexer';
import { prepare } from '../formatter';
import { LogicalLine } from '../lines';
import { SymbolIndex } from './digest';

export interface ImportContext {
    index: SymbolIndex;
    /** Verse path of the file's own package, e.g. `/me@fortnite.com/Project`: always in scope. */
    packagePath?: string;
    /** Names defined in the package's other files. */
    externalDefinitions?: ReadonlySet<string>;
}

export interface UsingStatement {
    /** `/Verse.org/Simulation`, or the bare module name for a relative `using { Name }`. */
    path: string;
    relative: boolean;
    /** Zero-based physical line. */
    line: number;
    token: Token;
}

export interface MissingImport {
    path: string;
    /** Names this module provides, each with its first use in the file. */
    names: Array<{ name: string; token: Token }>;
}

export interface AmbiguousName {
    name: string;
    token: Token;
    candidates: string[];
}

export interface ImportAnalysis {
    usings: UsingStatement[];
    missing: MissingImport[];
    ambiguous: AmbiguousName[];
    /** Imports that provide nothing this file uses (only modules found in the index). */
    unused: UsingStatement[];
}

/** Modules that are always in scope. */
const IMPLICIT_MODULES = ['/Verse.org/Verse'];

const KEYWORDS = new Set([
    'using', 'var', 'set', 'if', 'then', 'else', 'for', 'do', 'loop', 'break', 'return', 'yield', 'case', 'block',
    'spawn', 'sync', 'race', 'rush', 'branch', 'defer', 'class', 'struct', 'interface', 'module', 'enum', 'type',
    'where', 'and', 'or', 'not', 'true', 'false', 'self', 'Self', 'super', 'external', 'array', 'map', 'option',
    'tuple', 'logic', 'int', 'float', 'string', 'char', 'char32', 'rational', 'void', 'any', 'comparable', 'until',
    'while', 'profile', 'continue', 'in', 'of', 'at', 'with', 'is', 'to', 'subtype', 'castable_subtype',
    'concrete_subtype', 'operator', 'prefix', 'postfix', 'scoped', 'live', 'false', 'none',
]);

const isComment = (t: Token) => t.kind === 'comment' || t.kind === 'blockComment';
const isOp = (t: Token | undefined, text: string) => !!t && t.kind === 'op' && t.text === text;

/** `using { /Path }` or `using { Name }` on its own line. */
function usingOf(line: LogicalLine): UsingStatement | undefined {
    const t = line.tokens.filter((x) => !isComment(x));
    if (
        t.length === 4 &&
        t[0].kind === 'ident' && t[0].text === 'using' &&
        t[1].kind === 'open' && t[1].text === '{' &&
        (t[2].kind === 'path' || t[2].kind === 'ident') &&
        t[3].kind === 'close' && t[3].text === '}'
    ) {
        return { path: t[2].text, relative: t[2].kind === 'ident', line: t[0].line, token: t[2] };
    }
    return undefined;
}

interface Scan {
    usings: UsingStatement[];
    /** Names the file defines (declarations, parameters, bindings). */
    definitions: Set<string>;
    /** Unqualified uses that may need an import, in order, with archetype field labels. */
    uses: Array<{ name: string; token: Token; fields?: string[] }>;
    /** Every identifier and attribute name in the file, members included. */
    allNames: Set<string>;
    /** Types named as parents in `class(...)`, `struct(...)` and `interface(...)` headers. */
    bases: Set<string>;
    /** Types the file states for each local name: `X := T{...}`, `X:T` (a name reused in several branches can have several). */
    varTypes: Map<string, Set<string>>;
    /** `Receiver.Method` uses, for extension methods: `NewEntity.SetGlobalTransform(...)`. */
    memberCalls: Array<{ receiver: string; name: string; token: Token }>;
}

function scan(text: string): Scan {
    const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const { tokens, partner, lines } = prepare(body, 4);
    const code = tokens.filter((t) => !isComment(t) && t.kind !== 'newline');
    const index = new Map<Token, number>();
    code.forEach((t, i) => index.set(t, i));

    const usings: UsingStatement[] = [];
    const usingTokens = new Set<Token>();
    for (const line of lines) {
        const u = usingOf(line);
        if (u) {
            usings.push(u);
            line.tokens.forEach((t) => usingTokens.add(t));
        }
    }

    // Enclosing bracket of each token.
    const enclosing = new Map<Token, Token | undefined>();
    const stack: Token[] = [];
    for (const t of code) {
        if (t.kind === 'close') stack.pop();
        enclosing.set(t, stack[stack.length - 1]);
        if (t.kind === 'open') stack.push(t);
    }

    const definitions = new Set<string>();
    const labels = new Set<Token>();
    const allNames = new Set<string>();
    const uses: Scan['uses'] = [];
    const bases = new Set<string>();
    const varTypes = new Map<string, Set<string>>();
    const memberCalls: Scan['memberCalls'] = [];
    const setType = (name: string, type: string) => {
        let set = varTypes.get(name);
        if (!set) varTypes.set(name, (set = new Set()));
        set.add(type);
    };

    for (let i = 0; i < code.length; i++) {
        const t = code[i];
        if (t.kind === 'attribute') {
            allNames.add(t.text.slice(1));
            continue;
        }
        if (t.kind !== 'ident' || usingTokens.has(t)) continue;
        allNames.add(t.text);
        if (t.text === 'class' || t.text === 'struct' || t.text === 'interface') {
            let k = i + 1;
            while (code[k]?.kind === 'specifier') k++;
            const open = code[k];
            if (open?.kind === 'open' && open.text === '(') {
                const end = index.get(partner.get(open)!) ?? k;
                for (let m = k + 1; m < end; m++) if (code[m].kind === 'ident' && enclosing.get(code[m]) === open) bases.add(code[m].text);
            }
        }
        let j = i + 1;
        while (code[j]?.kind === 'specifier') j++;
        const next = code[j];
        if (isOp(code[i - 1], '.') && code[i - 2]?.kind === 'ident' && !isOp(code[i - 3], '.') && code[i - 1].ws === '' && t.ws === '') {
            memberCalls.push({ receiver: code[i - 2].text, name: t.text, token: t });
        }
        // Stated types: X := T{...} and X:T
        if (isOp(next, ':=') && code[j + 1]?.kind === 'ident' && code[j + 2]?.kind === 'open' && code[j + 2].text === '{' && code[j + 2].ws === '') {
            setType(t.text, code[j + 1].text);
        } else if (isOp(next, ':') && code[j + 1]?.kind === 'ident' && !KEYWORDS.has(code[j + 1].text) && !KEYWORDS.has(t.text)) {
            setType(t.text, code[j + 1].text);
        }
        if (isOp(next, ':=')) {
            // `Name := Value` inside `{ }` is a field initializer, not a definition.
            if (enclosing.get(t)?.text === '{' && !isOp(code[i - 1], '.')) labels.add(t);
            else definitions.add(t.text);
        } else if (isOp(next, ':') && !KEYWORDS.has(t.text)) {
            definitions.add(t.text);
        } else if (next?.kind === 'open' && next.text === '(' && next.ws === '') {
            // Function definition: Name(...)<specs>:type = / Name(...) := / Name(...)<specs> =
            const close = partner.get(next);
            let k = close ? index.get(close)! + 1 : -1;
            while (k > 0 && code[k]?.kind === 'specifier') k++;
            if (k > 0 && (isOp(code[k], ':') || isOp(code[k], ':=') || isOp(code[k], '='))) {
                const lineStart = i === 0 || code[i - 1].line !== t.line || code[i - 1].kind === 'attribute';
                if (lineStart) definitions.add(t.text);
            }
        }
    }

    for (let i = 0; i < code.length; i++) {
        const t = code[i];
        if (t.kind !== 'ident' || usingTokens.has(t) || labels.has(t) || KEYWORDS.has(t.text)) continue;
        if (isOp(code[i - 1], '.') || isOp(code[i - 1], '?')) continue; // member access, named parameter
        // (/Path:)Name is already qualified
        if (code[i - 1]?.kind === 'close' && isOp(code[i - 2], ':') && code[i - 3]?.kind === 'path') continue;
        let fields: string[] | undefined;
        const brace = code[i + 1];
        if (brace?.kind === 'open' && brace.text === '{') {
            fields = [];
            const close = partner.get(brace);
            const end = close ? index.get(close)! : i + 1;
            for (let k = i + 2; k < end; k++) if (labels.has(code[k]) && enclosing.get(code[k]) === brace) fields.push(code[k].text);
        }
        uses.push({ name: t.text, token: t, fields });
    }
    for (let i = 0; i < code.length; i++) {
        if (code[i].kind === 'attribute') uses.push({ name: code[i].text.slice(1), token: code[i] });
    }
    // Names inside string interpolations: "Score: {GetScore()}"
    for (const t of code) {
        if (t.kind !== 'string' || !t.interps?.length) continue;
        for (const [from, to] of t.interps) {
            let inner: Token[];
            try {
                inner = tokenize(t.text.slice(from, to)).filter((x) => !isComment(x) && x.kind !== 'newline');
            } catch {
                continue;
            }
            inner.forEach((x, k) => {
                if (x.kind !== 'ident') return;
                allNames.add(x.text);
                if (KEYWORDS.has(x.text) || isOp(inner[k - 1], '.') || isOp(inner[k + 1], ':=')) return;
                const offset = from + x.start;
                const before = t.text.slice(0, offset);
                const nl = before.lastIndexOf('\n');
                const line = t.line + (before.match(/\n/g)?.length ?? 0);
                const col = nl < 0 ? t.col + offset : offset - nl - 1;
                uses.push({ name: x.text, token: { ...x, start: t.start + offset, end: t.start + offset + x.text.length, line, col } });
            });
        }
    }
    uses.sort((a, b) => a.token.start - b.token.start);
    return { usings, definitions, uses, allNames, bases, varTypes, memberCalls };
}

/** Names a Verse file defines, for use as `ImportContext.externalDefinitions` of its sibling files. */
export function collectDefinitions(text: string): Set<string> {
    try {
        return scan(text).definitions;
    } catch {
        return new Set();
    }
}

/** Analyze a file's imports. Throws a LexError if the file cannot be tokenized. */
export function analyzeImports(text: string, ctx: ImportContext): ImportAnalysis {
    const { index } = ctx;
    const s = scan(text);
    const local = (name: string) => s.definitions.has(name) || !!ctx.externalDefinitions?.has(name);

    const inScope = new Set<string>(IMPLICIT_MODULES);
    if (ctx.packagePath) inScope.add(ctx.packagePath);
    const relative = s.usings.filter((u) => u.relative).map((u) => u.path);
    for (const u of s.usings) if (!u.relative) inScope.add(u.path);
    const visible = (path: string) =>
        inScope.has(path) || relative.some((r) => path.endsWith(`/${r}`)) ||
        (!!ctx.packagePath && path.startsWith(`${ctx.packagePath}/`) && !path.slice(ctx.packagePath.length + 1).includes('/'));

    // Members of the parent types this file's classes inherit from can be called unqualified.
    const inherited = new Set<string>();
    for (const base of s.bases) for (const path of index.modulesFor(base)) index.membersOf(path, base)?.forEach((m) => inherited.add(m));

    // Unresolved names, with their first use and the union of archetype fields seen.
    // Extension-method uses are keyed `.Name` and carry their own candidate modules.
    const pending = new Map<string, { name: string; token: Token; fields: Set<string>; candidates?: string[] }>();
    for (const use of s.uses) {
        if (local(use.name)) continue;
        const candidates = index.modulesFor(use.name);
        if (candidates.length === 0 || candidates.some(visible)) continue;
        if (inherited.has(use.name)) continue;
        let p = pending.get(use.name);
        if (!p) pending.set(use.name, (p = { name: use.name, token: use.token, fields: new Set() }));
        use.fields?.forEach((f) => p!.fields.add(f));
    }

    // `X.Method(...)` where Method is an extension method: only when the file states X's type,
    // the extension's receiver is that type or one it inherits from, and the type has no method of that name.
    for (const call of s.memberCalls) {
        const extensions = index.extensionsOf(call.name);
        if (extensions.length === 0) continue;
        const types = s.varTypes.get(call.receiver);
        if (!types?.size) continue;
        // The extension must apply to every type the name is given.
        const lineages = [...types].map((t) => index.ancestorsOf(t));
        const ownMethod = lineages.some((anc) => [...anc].some((a) => index.modulesFor(a).some((path) => index.membersOf(path, a)?.has(call.name))));
        if (ownMethod) continue;
        const candidates = [...new Set(extensions.filter((e) => lineages.every((anc) => anc.has(e.receiver))).map((e) => e.path))];
        if (candidates.length === 0 || candidates.some(visible)) continue;
        const key = `.${call.name}`;
        if (!pending.has(key)) pending.set(key, { name: call.name, token: call.token, fields: new Set(), candidates });
    }

    const added = new Map<string, MissingImport>();
    const candidatesOf = (name: string, fields: Set<string>, explicit?: string[]) => {
        if (explicit) return explicit;
        let c = index.modulesFor(name);
        if (fields.size > 0) {
            const fit = c.filter((path) => {
                const members = index.membersOf(path, name);
                return !members || [...fields].every((f) => members.has(f));
            });
            if (fit.length > 0) c = fit;
        }
        return c;
    };

    // Resolve unique names first; an added module can then settle names that were ambiguous.
    let changed = true;
    while (changed && pending.size > 0) {
        changed = false;
        for (const [key, p] of pending) {
            const c = candidatesOf(p.name, p.fields, p.candidates);
            if (c.some((path) => visible(path) || added.has(path))) {
                const path = c.find((x) => added.has(x));
                if (path) added.get(path)!.names.push({ name: p.name, token: p.token });
                pending.delete(key);
                changed = true;
            } else if (c.length === 1) {
                added.set(c[0], { path: c[0], names: [{ name: p.name, token: p.token }] });
                pending.delete(key);
                changed = true;
            }
        }
    }

    const ambiguous: AmbiguousName[] = [...pending.values()].map((p) => ({ name: p.name, token: p.token, candidates: candidatesOf(p.name, p.fields, p.candidates) }));

    // Unused: only judged when every import is a known module and none is relative.
    const unused: UsingStatement[] = [];
    if (relative.length === 0) {
        for (const u of s.usings) {
            const exports = index.exports(u.path);
            if (!exports || exports.size === 0) continue;
            let used = false;
            for (const name of exports.keys()) {
                if (s.allNames.has(name)) {
                    used = true;
                    break;
                }
            }
            if (!used) unused.push(u);
        }
    }

    return { usings: s.usings, missing: [...added.values()].sort((a, b) => (a.path < b.path ? -1 : 1)), ambiguous, unused };
}
