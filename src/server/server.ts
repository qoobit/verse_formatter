import {
    CodeAction,
    CodeActionKind,
    CodeActionParams,
    createConnection,
    Diagnostic,
    DiagnosticSeverity,
    DidChangeConfigurationNotification,
    InitializeResult,
    ProposedFeatures,
    TextDocuments,
    TextDocumentSyncKind,
    TextEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { formatEdits } from '../core/formatter';
import { lintVerse, LintFix } from '../core/linter';
import { FormatOptions, Severity } from '../core/options';

const SOURCE = 'qoobit-verse';

interface Settings {
    format: Partial<FormatOptions> & { enable?: boolean };
    lint: { enable?: boolean; ignoreDigestFiles?: boolean; rules?: Record<string, Severity> };
}

const DEFAULT_SETTINGS: Settings = { format: { enable: true }, lint: { enable: true, ignoreDigestFiles: true, rules: {} } };

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
const settingsCache = new Map<string, Promise<Settings>>();
const pending = new Map<string, NodeJS.Timeout>();
const warnedFormatFailure = new Set<string>();
let hasConfigurationCapability = false;

connection.onInitialize((params): InitializeResult => {
    hasConfigurationCapability = !!params.capabilities.workspace?.configuration;
    return {
        capabilities: {
            textDocumentSync: TextDocumentSyncKind.Incremental,
            documentFormattingProvider: true,
            documentRangeFormattingProvider: true,
            codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
        },
        serverInfo: { name: 'QOOBIT Verse Language Server' },
    };
});

connection.onInitialized(() => {
    if (hasConfigurationCapability) {
        void connection.client.register(DidChangeConfigurationNotification.type, { section: 'qoobitVerse' });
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

// ---------------------------------------------------------------- formatting

async function format(doc: TextDocument, range?: { startLine: number; endLine: number }): Promise<TextEdit[] | null> {
    const settings = await getSettings(doc.uri);
    if (settings.format.enable === false) return null;
    const { edits, error } = formatEdits(doc.getText(), settings.format, range);
    if (error) {
        connection.console.warn(`${doc.uri}: ${error}`);
        const key = `${doc.uri}@${doc.version}`;
        if (!warnedFormatFailure.has(key)) {
            warnedFormatFailure.add(key);
            void connection.window.showWarningMessage(`QOOBIT Verse Formatter: ${error}`);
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
    }).map((d) => ({
        range: d.range,
        severity: SEVERITY[d.severity],
        code: d.code,
        source: SOURCE,
        message: d.message,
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

connection.onCodeAction((params: CodeActionParams): CodeAction[] => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const actions: CodeAction[] = [];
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
