/**
 * Finds the UEFN digests for a Verse file and builds (and caches) its import context.
 *
 * UEFN writes, for each project it opens:
 *   %LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/<Project>/vproject/<Project>.vproject
 * whose `packages` list the project's source folder (`role: "Source"`, `dirPath` = its Content
 * folder) and the digest folders of its dependencies (Verse, UnrealEngine, Fortnite, assets).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildOf, changelist, DigestSource, SymbolIndex } from '../core/imports/digest';
import { collectDefinitions, ImportContext } from '../core/imports/analyze';

interface VPackage {
    name: string;
    dirPath: string;
    versePath?: string;
    role?: string;
    dependencies: string[];
}

interface VProject {
    file: string;
    mtimeMs: number;
    packages: VPackage[];
}

export interface DigestFile {
    file: string;
    rootPath?: string;
}

export interface ResolvedProject {
    /** How the digests were found. */
    origin: 'vproject' | 'fallback' | 'workspace' | 'local';
    /** Fortnite build of the digests, when known. */
    build?: string;
    /** The .vproject file, when found that way. */
    vproject?: string;
    /** Verse path and folder of the file's own package. */
    packagePath?: string;
    sourceDir?: string;
    digests: DigestFile[];
}

const KNOWN_ROOTS: Record<string, string> = { verse: '/Verse.org', unrealengine: '/UnrealEngine.com', fortnite: '/Fortnite.com' };

export interface VerseProjectsOptions {
    /** UEFN's VerseProject folder. Defaults to %LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject. */
    projectsRoot?: string;
}

/** Built-in API package names and their Verse roots. Project asset digests are never part of a built-in set. */
export const BUILTIN_PACKAGES: Record<string, string> = { Verse: '/Verse.org', UnrealEngine: '/UnrealEngine.com', Fortnite: '/Fortnite.com' };

/**
 * The built-in digests in `dir` (`dir/Verse/Verse.digest.verse`, ...), with the build they come from.
 * Older UEFN versions put them directly in the project folder; newer ones under `Digests/BuiltIn`.
 */
export function builtinSet(dir: string): { build: string; digests: DigestFile[] } | undefined {
    const digests: DigestFile[] = [];
    let build: string | undefined;
    for (const [name, rootPath] of Object.entries(BUILTIN_PACKAGES)) {
        const file = path.join(dir, name, `${name}.digest.verse`);
        let head: string;
        try {
            const fd = fs.openSync(file, 'r');
            try {
                const buf = Buffer.alloc(2048);
                head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
            } finally {
                fs.closeSync(fd);
            }
        } catch {
            continue;
        }
        digests.push({ file, rootPath });
        const b = buildOf(head);
        if (b && changelist(b) > changelist(build)) build = b;
    }
    // All three are needed for a complete picture of the API.
    if (digests.length < Object.keys(BUILTIN_PACKAGES).length || !build) return undefined;
    return { build, digests };
}

export function defaultVerseProjectsRoot(): string | undefined {
    const local = process.env.LOCALAPPDATA ?? (process.platform === 'win32' ? path.join(os.homedir(), 'AppData', 'Local') : undefined);
    return local ? path.join(local, 'UnrealEditorFortnite', 'Saved', 'VerseProject') : undefined;
}

/** Expands `~`, `%VAR%` and `${env:VAR}` in a user-supplied path. */
export function expandPath(p: string): string {
    let s = p.trim().replace(/\$\{env:([^}]+)\}/g, (_, v) => process.env[v] ?? '').replace(/%([^%]+)%/g, (m, v) => process.env[v] ?? m);
    if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(1));
    return path.resolve(s);
}

const norm = (p: string) => {
    const r = path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
};
const isInside = (file: string, dir: string) => {
    const f = norm(file);
    const d = norm(dir);
    return f === d || f.startsWith(d + '/');
};

function readVProject(file: string): VProject | undefined {
    try {
        const stat = fs.statSync(file);
        const json = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) as {
            packages?: Array<{ desc?: { name?: string; dirPath?: string; settings?: { versePath?: string; role?: string; dependencyPackages?: string[] } } }>;
        };
        const packages: VPackage[] = [];
        for (const p of json.packages ?? []) {
            const d = p.desc;
            if (!d?.name || !d.dirPath) continue;
            packages.push({
                name: d.name,
                dirPath: d.dirPath,
                versePath: d.settings?.versePath,
                role: d.settings?.role,
                dependencies: d.settings?.dependencyPackages ?? [],
            });
        }
        return { file, mtimeMs: stat.mtimeMs, packages };
    } catch {
        return undefined;
    }
}

function listDir(dir: string): fs.Dirent[] {
    try {
        return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return [];
    }
}

/** `*.digest.verse` files under `dir`, a few levels deep. */
function findDigests(dir: string, depth = 4): string[] {
    const out: string[] = [];
    for (const e of listDir(dir)) {
        const full = path.join(dir, e.name);
        if (e.isFile() && /\.digest\.verse$/i.test(e.name)) out.push(full);
        else if (e.isDirectory() && depth > 0 && !e.name.startsWith('.') && e.name !== 'node_modules') out.push(...findDigests(full, depth - 1));
    }
    return out;
}

/** Digest files of `pkg`'s dependencies, transitively. */
function dependencyDigests(project: VProject, roots: VPackage[]): DigestFile[] {
    const byName = new Map(project.packages.map((p) => [p.name, p]));
    const seen = new Set<string>();
    const out: DigestFile[] = [];
    const visit = (p: VPackage) => {
        for (const dep of p.dependencies) {
            if (seen.has(dep)) continue;
            seen.add(dep);
            const d = byName.get(dep);
            if (!d) continue;
            for (const file of findDigests(d.dirPath)) out.push({ file, rootPath: d.versePath });
            visit(d);
        }
    };
    roots.forEach(visit);
    return out;
}

export class VerseProjects {
    private projects: VProject[] = [];
    private lastScan = 0;
    private readonly indexes = new Map<string, SymbolIndex>();
    private readonly definitions = new Map<string, { mtimeMs: number; names: Set<string> }>();
    private readonly listings = new Map<string, { at: number; files: string[] }>();
    private localCache?: { at: number; value: { build: string; digests: DigestFile[] } | undefined };
    private workspaceCache?: { at: number; key: string; value: ResolvedProject | undefined };
    private readonly projectsRoot: string | undefined;

    constructor(private readonly options: VerseProjectsOptions = {}) {
        this.projectsRoot = 'projectsRoot' in options ? options.projectsRoot : defaultVerseProjectsRoot();
    }

    private scan(force: boolean): void {
        const now = Date.now();
        if (!force && now - this.lastScan < 10_000) return;
        this.lastScan = now;
        if (!this.projectsRoot) return;
        const found: VProject[] = [];
        for (const e of listDir(this.projectsRoot)) {
            if (!e.isDirectory()) continue;
            const dir = path.join(this.projectsRoot, e.name, 'vproject');
            for (const f of listDir(dir)) {
                if (!f.isFile() || !f.name.endsWith('.vproject')) continue;
                const full = path.join(dir, f.name);
                const cached = this.projects.find((p) => p.file === full);
                let mtime = 0;
                try {
                    mtime = fs.statSync(full).mtimeMs;
                } catch {
                    continue;
                }
                const proj = cached && cached.mtimeMs === mtime ? cached : readVProject(full);
                if (proj) found.push(proj);
            }
        }
        this.projects = found;
    }

    /**
     * Finds the digests for `filePath`, first match wins:
     *   1. the UEFN project that contains the file (its .vproject),
     *   2. `fallback` paths the user configured (files or folders),
     *   3. digests inside the open workspace folders,
     *   4. the newest built-in digests any UEFN project on this machine has.
     */
    resolve(filePath: string | undefined, fallback: string[] = [], workspaceFolders: string[] = []): ResolvedProject | undefined {
        if (filePath) {
            for (const force of [false, true]) {
                this.scan(force && Date.now() - this.lastScan > 2_000);
                for (const proj of this.projects) {
                    const source = proj.packages.filter((p) => p.role === 'Source' && isInside(filePath, p.dirPath));
                    if (source.length === 0) continue;
                    // Most specific source folder wins.
                    source.sort((a, b) => b.dirPath.length - a.dirPath.length);
                    const digests = dependencyDigests(proj, [source[0]]);
                    if (digests.length === 0) continue;
                    return { origin: 'vproject', vproject: proj.file, packagePath: source[0].versePath, sourceDir: source[0].dirPath, digests };
                }
            }
        }
        const digests: DigestFile[] = [];
        for (const raw of fallback) {
            if (!raw || !raw.trim()) continue;
            const p = expandPath(raw);
            let stat: fs.Stats;
            try {
                stat = fs.statSync(p);
            } catch {
                continue;
            }
            if (stat.isFile()) {
                digests.push({ file: p, rootPath: guessRoot(p) });
                continue;
            }
            // A UEFN VerseProject folder: use its vproject's external packages.
            const vdir = path.join(p, 'vproject');
            const vfile = listDir(vdir).find((f) => f.isFile() && f.name.endsWith('.vproject'));
            const proj = vfile ? readVProject(path.join(vdir, vfile.name)) : undefined;
            if (proj) {
                for (const pkg of proj.packages.filter((x) => x.role !== 'Source')) {
                    for (const file of findDigests(pkg.dirPath)) digests.push({ file, rootPath: pkg.versePath });
                }
                continue;
            }
            for (const file of findDigests(p)) digests.push({ file, rootPath: guessRoot(file) });
        }
        if (digests.length > 0) return { origin: 'fallback', digests };

        const inWorkspace = this.workspaceDigests(workspaceFolders);
        if (inWorkspace) return inWorkspace;

        const local = this.newestLocalBuiltins();
        if (local) return { origin: 'local', digests: local.digests, build: local.build };
        return undefined;
    }

    /**
     * Digests in the open workspace folders. UEFN's generated .code-workspace includes a "Built-in Digests"
     * folder; a repository can also keep its own copy. The newest complete Verse/UnrealEngine/Fortnite set
     * wins; otherwise any digests found are used.
     */
    workspaceDigests(folders: string[]): ResolvedProject | undefined {
        const now = Date.now();
        const key = folders.map(norm).sort().join('|');
        if (this.workspaceCache && this.workspaceCache.key === key && now - this.workspaceCache.at < 60_000) return this.workspaceCache.value;
        let best: { build: string; digests: DigestFile[] } | undefined;
        const loose: DigestFile[] = [];
        for (const folder of folders) {
            const set = builtinSet(folder) ?? builtinSet(path.join(folder, 'Digests', 'BuiltIn')) ?? builtinSet(path.join(folder, 'BuiltIn'));
            if (set) {
                if (!best || changelist(set.build) > changelist(best.build)) best = set;
                continue;
            }
            for (const file of findDigests(folder, 3)) loose.push({ file, rootPath: guessRoot(file) });
        }
        const value: ResolvedProject | undefined = best
            ? { origin: 'workspace', digests: best.digests, build: best.build }
            : loose.length
              ? { origin: 'workspace', digests: loose }
              : undefined;
        this.workspaceCache = { at: now, key, value };
        return value;
    }

    /** The built-in API digests (Verse, UnrealEngine, Fortnite) from the newest build any UEFN project on this machine has. */
    newestLocalBuiltins(): { build: string; digests: DigestFile[] } | undefined {
        const now = Date.now();
        if (this.localCache && now - this.localCache.at < 60_000) return this.localCache.value;
        let best: { build: string; digests: DigestFile[] } | undefined;
        if (this.projectsRoot) {
            for (const e of listDir(this.projectsRoot)) {
                if (!e.isDirectory()) continue;
                const base = path.join(this.projectsRoot, e.name);
                const set = builtinSet(path.join(base, 'Digests', 'BuiltIn')) ?? builtinSet(base);
                if (set && (!best || changelist(set.build) > changelist(best.build))) best = set;
            }
        }
        this.localCache = { at: now, value: best };
        return best;
    }

    /** The symbol index for a set of digests, cached until a digest changes. */
    index(digests: DigestFile[]): SymbolIndex {
        const stamped = digests.map((d) => {
            let m = 0;
            try {
                m = fs.statSync(d.file).mtimeMs;
            } catch {
                /* missing */
            }
            return `${d.file}|${d.rootPath ?? ''}|${m}`;
        });
        const key = stamped.sort().join('\n');
        let idx = this.indexes.get(key);
        if (!idx) {
            const sources: DigestSource[] = [];
            for (const d of digests) {
                try {
                    sources.push({ text: fs.readFileSync(d.file, 'utf8'), rootPath: d.rootPath, name: d.file });
                } catch {
                    /* unreadable */
                }
            }
            idx = SymbolIndex.fromDigests(sources);
            if (this.indexes.size > 8) this.indexes.clear();
            this.indexes.set(key, idx);
        }
        return idx;
    }

    /** Names defined in the package's other `.verse` files. */
    private siblingDefinitions(sourceDir: string, exclude: string | undefined): Set<string> {
        const now = Date.now();
        let listing = this.listings.get(sourceDir);
        if (!listing || now - listing.at > 5_000) {
            const files: string[] = [];
            const walk = (dir: string, depth: number) => {
                for (const e of listDir(dir)) {
                    if (files.length >= 2000) return;
                    const full = path.join(dir, e.name);
                    if (e.isDirectory() && depth > 0 && !e.name.startsWith('.')) walk(full, depth - 1);
                    else if (e.isFile() && /\.verse$/i.test(e.name) && !/\.digest\.verse$/i.test(e.name)) files.push(full);
                }
            };
            walk(sourceDir, 12);
            listing = { at: now, files };
            this.listings.set(sourceDir, listing);
        }
        const names = new Set<string>();
        const skip = exclude ? norm(exclude) : undefined;
        for (const file of listing.files) {
            if (norm(file) === skip) continue;
            let mtimeMs = 0;
            try {
                mtimeMs = fs.statSync(file).mtimeMs;
            } catch {
                continue;
            }
            let cached = this.definitions.get(file);
            if (!cached || cached.mtimeMs !== mtimeMs) {
                let text = '';
                try {
                    text = fs.readFileSync(file, 'utf8');
                } catch {
                    /* unreadable */
                }
                cached = { mtimeMs, names: collectDefinitions(text) };
                this.definitions.set(file, cached);
            }
            cached.names.forEach((n) => names.add(n));
        }
        return names;
    }

    /** Import context for `filePath`, or undefined if no digests can be found. */
    importContext(
        filePath: string | undefined,
        fallback: string[] = [],
        workspaceFolders: string[] = [],
    ): { context: ImportContext; project: ResolvedProject } | undefined {
        const project = this.resolve(filePath, fallback, workspaceFolders);
        if (!project) return undefined;
        const index = this.index(project.digests);
        const externalDefinitions = project.sourceDir ? this.siblingDefinitions(project.sourceDir, filePath) : undefined;
        return { context: { index, packagePath: project.packagePath, externalDefinitions }, project };
    }
}

function guessRoot(file: string): string | undefined {
    const base = path.basename(file).replace(/\.digest\.verse$/i, '').toLowerCase();
    return KNOWN_ROOTS[base];
}
