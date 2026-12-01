/**
 * Runs the formatter over real-world Verse files (Epic's API digests and any
 * project sources found locally). Files are only read; output stays in memory.
 *
 * Set VERSE_CORPUS to a ';'-separated list of files/directories to add more.
 * Missing locations are skipped, so this suite passes on machines without UEFN.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { formatVerse } from '../src/core/formatter';
import { lintVerse } from '../src/core/linter';

function collect(target: string, out: string[]) {
    if (!fs.existsSync(target)) return;
    const stat = fs.statSync(target);
    if (stat.isFile()) {
        if (target.endsWith('.verse')) out.push(target);
        return;
    }
    for (const entry of fs.readdirSync(target)) collect(path.join(target, entry), out);
}

const roots: string[] = [];
const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
const projects = path.join(local, 'UnrealEditorFortnite', 'Saved', 'VerseProject');
if (fs.existsSync(projects)) {
    for (const p of fs.readdirSync(projects)) roots.push(path.join(projects, p, 'Digests'));
}
for (const extra of (process.env.VERSE_CORPUS ?? '').split(';').filter(Boolean)) roots.push(extra);

const files: string[] = [];
for (const r of roots) collect(r, files);

describe.skipIf(files.length === 0)('real-world corpus', () => {
    it.each(files.map((f) => [path.basename(f), f]))('%s formats safely and idempotently', (_name, file) => {
        const src = fs.readFileSync(file, 'utf8');
        const first = formatVerse(src);
        expect(first.error).toBeUndefined();
        const second = formatVerse(first.text);
        expect(second.error).toBeUndefined();
        expect(second.text).toBe(first.text);
        // Epic's generated digests are already 4-space indented
        expect(lintVerse(first.text).filter((d) => d.code === 'QV201')).toEqual([]);
    });
});
