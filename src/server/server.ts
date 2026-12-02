import {
    CodeAction,
    CodeActionKind,
    CodeActionParams,
    createConnection,
    Diagnostic,
    DiagnosticSeverity,
    DiagnosticTag,
    DidChangeConfigurationNotification,
    InitializeResult,
    ProposedFeatures,
    TextDocuments,
    TextDocumentSyncKind,
    TextEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { fileURLToPath } from 'url';
import { addMissingImports, formatEdits } from '../core/formatter';
import { computeEdits } from '../core/diff';
import { ImportContext } from '../core/imports/analyze';
import { lintVerse, LintFix } from '../core/linter';
import { FormatOptions, Severity } from '../core/options';
import { VerseProjects } from '../node/verseProject';

const SOURCE = 'qoobit-verse';
const ADD_MISSING_IMPORTS = 'source.addMissingImports';

interface Settings {
    format: Partial<FormatOptions> & { enable?: boolean };
    lint: { enable?: boolean; ignoreDigestFiles?: boolean; rules?: Record<string, Severity> };
    imports: { digestPaths?: string[] };
}

const DEFAULT_SETTINGS: Settings = {
    format: { enable: true },
    lint: { enable: true, ignoreDigestFiles: true, rules: {} },
    imports: { digestPaths: [] },
};

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const settingsCache = new Map<string, Promise<Settings>>();
const pending = new Map<string, NodeJS.Timeout>();
const warnedFormatFailure = new Set<string>();
let hasConfigurationCapability = false;
/** Open workspace folders, searched for digests (UEFN's workspace includes its "Built-in Digests" folder). */
let workspaceFolders: string[] = [];
let supportsWorkspaceFolders = false;

connection.onInitialize((params): InitializeResult => {
    hasConfigurationCapability = !!params.capabilities.workspace?.configuration;
    supportsWorkspaceFolders = !!params.capabilities.workspace?.workspaceFolders;
    workspaceFolders = (params.workspaceFolders ?? []).map((f) => filePathOf(f.uri)).filter((p): p is string => !!p);
    if (workspaceFolders.length === 0 && params.rootUri) workspaceFolders = [filePathOf(params.rootUri)].filter((p): p is string => !!p);
    return {
        capabilities: {
            textDocumentSync: TextDocumentSyncKind.Incremental,
            documentFormattingProvider: true,
            documentRangeFormattingProvider: true,
            codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix, ADD_MISSING_IMPORTS] },
            workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
        },
        serverInfo: { name: 'QOOBIT Verse Language Server' },
    };
});

connection.onInitialized(() => {
    if (hasConfigurationCapability) {
        void connection.client.register(DidChangeConfigurationNotification.type, { section: 'qoobitVerse' });
    }
    if (supportsWorkspaceFolders) {
        connection.workspace.onDidChangeWorkspaceFolders((e) => {
            const removed = new Set(e.removed.map((f) => filePathOf(f.uri)));
            workspaceFolders = workspaceFolders.filter((f) => !removed.has(f));
            for (const f of e.added) {
                const p = filePathOf(f.uri);
                if (p) workspaceFolders.push(p);
            }
            documents.all().forEach(scheduleValidation);
        });
    }
});

function getSettings(uri: string): Promise<Settings> {
    if (!hasConfigurationCapability) return Promise.resolve(DEFAULT_SETTINGS);
    let result = settingsCache.get(uri);
    if (!result) {
        result = connection.workspace
            .getConfiguration({ scopeUri: uri, section: 'qoobitVerse' })
            .then((s: Partial<Settings> | null) => ({
                format: { ...DEFAULT_SETTINGS.format, ...(s?.format ?? {}) },
                lint: { ...DEFAULT_SETTINGS.lint, ...(s?.lint ?? {}) },
                imports: { ...DEFAULT_SETTINGS.imports, ...(s?.imports ?? {}) },
            }))
            .catch(() => DEFAULT_SETTINGS);
        settingsCache.set(uri, result);
    }
    return result;
}

connection.onDidChangeConfiguration(() => {
    settingsCache.clear();
    documents.all().forEach(scheduleValidation);
});

/**
 * Shows a warning. vscode-languageserver sends it as a request even without actions (typed `void`);
 * a client that rejects it must not leave an unhandled rejection that ends the server.
 */
function showWarning(message: string): void {
    Promise.resolve(connection.window.showWarningMessage(message) as unknown).catch(() => connection.console.warn(message));
}

// ---------------------------------------------------------------- imports

const projects = new VerseProjects();
const loggedSources = new Set<string>();
let warnedNoDigests = false;
const loggedIndexErrors = new Set<string>();

function filePathOf(uri: string): string | undefined {
    if (!uri.startsWith('file:')) return undefined;
    try {
        return fileURLToPath(uri);
    } catch {
        return undefined;
    }
}

/**
 * Import context for a document: its UEFN project's digests, or the fallback digests.
 * `warn`: 'once' shows the "no digests" warning once per session, 'always' every time.
 */
function importContext(doc: TextDocument, settings: Settings, warn: 'never' | 'once' | 'always'): ImportContext | undefined {
    const filePath = filePathOf(doc.uri);
    if (filePath && /.digest.verse$/i.test(filePath)) return undefined;
    let found: ReturnType<VerseProjects['importContext']>;
    try {
        found = projects.importContext(filePath, settings.imports.digestPaths ?? [], workspaceFolders);
    } catch (e) {
        connection.console.error(`Could not load Verse digests: ${(e as Error).message}`);
        return undefined;
    }
    if (!found) {
        if (warn === 'always' || (warn === 'once' && !warnedNoDigests)) {
            warnedNoDigests = true;
            showWarning(
                'QOOBIT Verse: No Verse digests were found, so missing imports cannot be detected. ' +
                    'Open a project in UEFN once to generate them, or set "qoobitVerse.imports.digestPaths" to ' +
                    'digest files or a folder that contains them.',
            );
        }
        return undefined;
    }
    const sourceKey = `${found.project.origin}|${found.project.vproject ?? ''}|${found.project.build ?? ''}`;
    if (!loggedSources.has(sourceKey)) {
        loggedSources.add(sourceKey);
        const where =
            found.project.origin === 'vproject' ? `project digests (${found.project.vproject})`
            : found.project.origin === 'fallback' ? 'qoobitVerse.imports.digestPaths'
            : found.project.origin === 'workspace' ? `digests in the workspace (${found.project.build ?? 'build unknown'})`
            : `the newest UEFN digests on this machine (${found.project.build})`;
        connection.console.info(`Verse imports: using ${where}.`);
    }
    for (const err of found.context.index.errors) {
        if (loggedIndexErrors.has(err)) continue;
        loggedIndexErrors.add(err);
        connection.console.warn(`Skipped a Verse digest: ${err}`);
    }
    return found.context;
}

// ---------------------------------------------------------------- formatting

async function format(doc: TextDocument, range?: { startLine: number; endLine: number }): Promise<TextEdit[] | null> {
    const settings = await getSettings(doc.uri);
    if (settings.format.enable === false) return null;
    const imports = !range && settings.format.addMissingImports !== false ? importContext(doc, settings, 'once') : undefined;
    const { edits, error } = formatEdits(doc.getText(), settings.format, range, imports);
    if (error) {
        connection.console.warn(`${doc.uri}: ${error}`);
        const key = `${doc.uri}@${doc.version}`;
        if (!warnedFormatFailure.has(key)) {
            warnedFormatFailure.add(key);
            showWarning(`QOOBIT Verse Formatter: ${error}`);
        }
        return null;
    }
    return edits.map((e) => TextEdit.replace({ start: doc.positionAt(e.startOffset), end: doc.positionAt(e.endOffset) }, e.newText));
}

connection.onDocumentFormatting(async (params) => {
    const doc = documents.get(params.textDocument.uri);
    return doc ? format(doc) : null;
});

connection.onDocumentRangeFormatting(async (params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return null;
    const endLine = params.range.end.character === 0 && params.range.end.line > params.range.start.line ? params.range.end.line - 1 : params.range.end.line;
    return format(doc, { startLine: params.range.start.line, endLine });
});

// ---------------------------------------------------------------- diagnostics

const SEVERITY: Record<Exclude<Severity, 'off'>, DiagnosticSeverity> = {
    error: DiagnosticSeverity.Error,
    warning: DiagnosticSeverity.Warning,
    info: DiagnosticSeverity.Information,
    hint: DiagnosticSeverity.Hint,
};

function scheduleValidation(doc: TextDocument) {
    const existing = pending.get(doc.uri);
    if (existing) clearTimeout(existing);
    pending.set(
        doc.uri,
        setTimeout(() => {
            pending.delete(doc.uri);
            void validate(doc);
        }, 250),
    );
}

async function validate(doc: TextDocument) {
    const settings = await getSettings(doc.uri);
    const isDigest = /\.digest\.verse$/i.test(doc.uri);
    if (settings.lint.enable === false || (isDigest && settings.lint.ignoreDigestFiles !== false)) {
        connection.sendDiagnostics({ uri: doc.uri, diagnostics: [] });
        return;
    }
    const current = documents.get(doc.uri);
    if (!current || current.version !== doc.version) return; // superseded
    const diagnostics: Diagnostic[] = lintVerse(doc.getText(), {
        indentSize: settings.format.indentSize,
        tabSize: settings.format.tabSize,
        rules: settings.lint.rules,
        imports: importContext(doc, settings, 'never'),
    }).map((d) => ({
        range: d.range,
        severity: SEVERITY[d.severity],
        code: d.code,
        source: SOURCE,
        message: d.message,
        tags: d.unnecessary ? [DiagnosticTag.Unnecessary] : undefined,
        data: d.fixes ? { fixes: d.fixes } : undefined,
    }));
    connection.sendDiagnostics({ uri: doc.uri, version: doc.version, diagnostics });
}

documents.onDidOpen((e) => scheduleValidation(e.document));
documents.onDidChangeContent((e) => scheduleValidation(e.document));
documents.onDidClose((e) => {
    settingsCache.delete(e.document.uri);
    connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
});

// ---------------------------------------------------------------- code actions

/** "Add missing imports" source action (Source Action menu, `editor.codeActionsOnSave`, the command). */
async function addMissingImportsAction(doc: TextDocument): Promise<CodeAction | undefined> {
    const settings = await getSettings(doc.uri);
    const imports = importContext(doc, settings, 'always');
    if (!imports) return undefined;
    const text = doc.getText();
    let updated: string;
    try {
        updated = addMissingImports(text, imports);
    } catch {
        return undefined; // cannot be tokenized
    }
    if (updated === text) return undefined;
    const edits = computeEdits(text, updated).map((e) =>
        TextEdit.replace({ start: doc.positionAt(e.startOffset), end: doc.positionAt(e.endOffset) }, e.newText),
    );
    return { title: 'Add missing imports', kind: ADD_MISSING_IMPORTS, edit: { changes: { [doc.uri]: edits } } };
}

connection.onCodeAction(async (params: CodeActionParams): Promise<CodeAction[]> => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const actions: CodeAction[] = [];
    const only = params.context.only;
    if (only?.some((k) => ADD_MISSING_IMPORTS === k || ADD_MISSING_IMPORTS.startsWith(`${k}.`))) {
        const action = await addMissingImportsAction(doc);
        if (action) actions.push(action);
    }
    if (only && !only.some((k) => k === CodeActionKind.QuickFix || CodeActionKind.QuickFix.startsWith(`${k}.`))) return actions;
    for (const diag of params.context.diagnostics) {
        if (diag.source !== SOURCE) continue;
        const fixes = (diag.data as { fixes?: LintFix[] } | undefined)?.fixes ?? [];
        fixes.forEach((fix, i) => {
            actions.push({
                title: fix.title,
                kind: CodeActionKind.QuickFix,
                diagnostics: [diag],
                isPreferred: i === 0,
                edit: { changes: { [doc.uri]: fix.edits.map((e) => TextEdit.replace(e.range, e.newText)) } },
            });
        });
        // Suppress for this line
        const line = diag.range.start.line;
        const lineText = doc.getText({ start: { line, character: 0 }, end: { line: line + 1, character: 0 } });
        const indent = /^[ \t]*/.exec(lineText)![0];
        const eol = lineText.endsWith('\r\n') ? '\r\n' : '\n';
        actions.push({
            title: `Disable ${diag.code} for this line`,
            kind: CodeActionKind.QuickFix,
            diagnostics: [diag],
            edit: {
                changes: {
                    [doc.uri]: [TextEdit.insert({ line, character: 0 }, `${indent}# qv-disable-next-line ${diag.code}${eol}`)],
                },
            },
        });
    }
    return actions;
});

documents.listen(connection);
connection.listen();
