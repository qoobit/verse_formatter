import { detectEol, prepare } from '../formatter';

const COMMENTED_USING_RE = /^#\s*using\s*\{\s*(\S+?)\s*\}\s*$/;

/**
 * Adds `using { /Path }` statements to a file. A top-level commented-out `# using { /Path }`
 * is uncommented in place; otherwise the statement goes at the end of the file's first block of
 * top-level `using` statements (or at the top of the file if it has none). The formatter's
 * `sortUsings` then puts it in order. Throws a LexError if the file cannot be tokenized.
 */
export function insertUsings(text: string, paths: string[]): string {
    if (paths.length === 0) return text;
    const bom = text.charCodeAt(0) === 0xfeff ? '﻿' : '';
    const body = bom ? text.slice(1) : text;
    const eol = detectEol(body);
    const { lines } = prepare(body, 4);
    const physical = body.split(/\r?\n/);

    const remaining = [...new Set(paths)];
    // 1. Uncomment `# using { /Path }` lines at the top level.
    for (const line of lines) {
        if (!line.commentOnly || line.depth !== 0 || line.indentWidth !== 0 || line.tokens.length !== 1) continue;
        const tok = line.tokens[0];
        if (tok.kind !== 'comment') continue;
        const m = COMMENTED_USING_RE.exec(tok.text);
        const at = m ? remaining.indexOf(m[1]) : -1;
        if (at < 0) continue;
        physical[tok.line] = `using { ${m![1]} }`;
        remaining.splice(at, 1);
    }

    // 2. Append the rest after the first run of top-level usings.
    if (remaining.length > 0) {
        const isUsing = (i: number) => {
            const t = lines[i].tokens;
            return !lines[i].continuation && lines[i].depth === 0 && t[0]?.kind === 'ident' && t[0].text === 'using' && t[1]?.text === '{';
        };
        const first = lines.findIndex((_, i) => isUsing(i));
        const added = remaining.map((p) => `using { ${p} }`);
        if (first >= 0) {
            let last = first;
            while (last + 1 < lines.length && (isUsing(last + 1) || isCommentedUsing(lines[last + 1].tokens[0]?.text))) last++;
            physical.splice(lines[last].endLine + 1, 0, ...added);
        } else {
            physical.splice(0, 0, ...added, '');
        }
    }
    return bom + physical.join(eol);
}

function isCommentedUsing(text: string | undefined): boolean {
    return !!text && COMMENTED_USING_RE.test(text);
}
