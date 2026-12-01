/**
 * Command-line entry point.
 *   node dist/cli.js [--check] [--write] [--lint] <files...>
 * --check  exit 1 if any file would change (no output written)
 * --write  rewrite files in place
 * --lint   print naming/style diagnostics
 * (default) print formatted text of a single file to stdout
 */
import * as fs from 'fs';
import { formatVerse } from './core/formatter';
import { lintVerse } from './core/linter';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const files = args.filter((a) => !a.startsWith('--'));
let exitCode = 0;

for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const result = formatVerse(src);
    if (result.error) {
        console.error(`${file}: ${result.error}`);
        exitCode = 2;
        continue;
    }
    const changed = result.text !== src;
    if (flags.has('--lint')) {
        for (const d of lintVerse(src)) {
            console.log(`${file}:${d.range.start.line + 1}:${d.range.start.character + 1} ${d.severity} ${d.code} ${d.message}`);
        }
    }
    if (flags.has('--check')) {
        if (changed) {
            console.log(`${file}: needs formatting`);
            exitCode = Math.max(exitCode, 1);
        }
    } else if (flags.has('--write')) {
        if (changed) {
            fs.writeFileSync(file, result.text, 'utf8');
            console.log(`${file}: formatted`);
        }
    } else if (!flags.has('--lint')) {
        process.stdout.write(result.text);
    }
}
process.exit(exitCode);
