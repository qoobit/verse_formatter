/**
 * End-to-end test of the bundled language server (dist/server.js) over stdio JSON-RPC.
 * Run `npm run build` first; the suite is skipped if the bundle is missing.
 */
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    createMessageConnection,
    MessageConnection,
    StreamMessageReader,
    StreamMessageWriter,
} from 'vscode-jsonrpc/node';
import { writeDigests } from './helpers/digests';

const serverPath = path.join(__dirname, '..', 'dist', 'server.js');
const uri = 'file:///c%3A/test/sample.verse';
const importsUri = 'file:///c%3A/test/imports.verse';
const importsText = 'using { /UnrealEngine.com/Temporary/Logging }\nF():void =\n    X := Roll(0, 1)\n';
/** Made-up digests, and an empty LOCALAPPDATA so the server never sees this machine's UEFN files. */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-server-'));
const digestPaths = [writeDigests(path.join(tmp, 'digests'))];
const isolatedLocalAppData = path.join(tmp, 'LocalAppData');
const text = 'GameManager := class():\n  @editable Btn : button_device = button_device{}\n  OnBegin<override>()<suspends>:void=\n    Print("hi")\n';

describe.skipIf(!fs.existsSync(serverPath))('language server', () => {
    let proc: ChildProcess;
    let conn: MessageConnection;
    const diagnostics: Array<{ uri: string; diagnostics: Array<{ code: string; data?: unknown }> }> = [];
    let diagnosticsArrived: () => void;
    const gotDiagnostics = new Promise<void>((r) => (diagnosticsArrived = r));

    beforeAll(async () => {
        proc = spawn(process.execPath, [serverPath, '--stdio'], { stdio: 'pipe', env: { ...process.env, LOCALAPPDATA: isolatedLocalAppData } });
        conn = createMessageConnection(new StreamMessageReader(proc.stdout!), new StreamMessageWriter(proc.stdin!));
        conn.onNotification('textDocument/publishDiagnostics', (p) => {
            diagnostics.push(p);
            if (p.diagnostics.length > 0) diagnosticsArrived();
        });
        conn.onRequest('workspace/configuration', (p: { items: unknown[] }) =>
            p.items.map(() => ({ format: { enable: true }, lint: { enable: true }, imports: { digestPaths } })),
        );
        conn.onRequest('client/registerCapability', () => null);
        conn.onNotification('window/logMessage', () => undefined);
        conn.onRequest('window/showMessageRequest', () => null);
        conn.listen();
        await conn.sendRequest('initialize', {
            processId: process.pid,
            rootUri: null,
            capabilities: { workspace: { configuration: true } },
        });
        await conn.sendNotification('initialized', {});
        await conn.sendNotification('textDocument/didOpen', {
            textDocument: { uri, languageId: 'verse', version: 1, text },
        });
        await conn.sendNotification('textDocument/didOpen', {
            textDocument: { uri: importsUri, languageId: 'verse', version: 1, text: importsText },
        });
    });

    afterAll(async () => {
        try {
            await conn.sendRequest('shutdown');
            await conn.sendNotification('exit');
        } catch {
            /* ignore */
        }
        conn?.dispose();
        proc?.kill();
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('formats a document', async () => {
        const edits: Array<{ newText: string }> = await conn.sendRequest('textDocument/formatting', {
            textDocument: { uri },
            options: { tabSize: 4, insertSpaces: true },
        });
        expect(edits.length).toBeGreaterThan(0);
        const joined = edits.map((e) => e.newText).join('');
        expect(joined).toContain('GameManager := class:\n');
        expect(joined).toContain('    @editable\n    Btn:button_device = button_device{}\n');
        expect(joined).toContain('    OnBegin<override>()<suspends>:void =\n        Print("hi")\n');
    });

    it('publishes naming diagnostics with quick fixes', async () => {
        await gotDiagnostics;
        const latest = diagnostics.filter((d) => d.uri === uri).pop()!;
        const codes = latest.diagnostics.map((d) => d.code).sort();
        expect(codes).toContain('QV101');
        expect(codes).toContain('QV203');
        expect(codes).toContain('QV204');

        const qv101 = latest.diagnostics.find((d) => d.code === 'QV101')!;
        const actions: Array<{ title: string }> = await conn.sendRequest('textDocument/codeAction', {
            textDocument: { uri },
            range: (qv101 as unknown as { range: unknown }).range,
            context: { diagnostics: [qv101] },
        });
        const titles = actions.map((a) => a.title);
        expect(titles.some((t) => t.startsWith("Rename 'GameManager' to 'game_manager'"))).toBe(true);
        expect(titles).toContain('Disable QV101 for this line');
    });

    it('offers Add Missing Imports as a source action', async () => {
        const actions: Array<{ title: string; kind: string; edit: { changes: Record<string, Array<{ newText: string }>> } }> =
            await conn.sendRequest('textDocument/codeAction', {
                textDocument: { uri: importsUri },
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                context: { diagnostics: [], only: ['source.addMissingImports'] },
            });
        expect(actions.map((a) => a.kind)).toEqual(['source.addMissingImports']);
        expect(actions[0].edit.changes[importsUri].map((e) => e.newText).join('')).toContain('using { /Verse.org/Dice }');
    });

    it('adds missing imports when formatting', async () => {
        const edits: Array<{ newText: string }> = await conn.sendRequest('textDocument/formatting', {
            textDocument: { uri: importsUri },
            options: { tabSize: 4, insertSpaces: true },
        });
        expect(edits.map((e) => e.newText).join('')).toContain('using { /Verse.org/Dice }');
    });

    it('fades unused imports', async () => {
        await expect.poll(() => diagnostics.filter((d) => d.uri === importsUri).pop()?.diagnostics.length ?? 0).toBeGreaterThan(0);
        const latest = diagnostics.filter((d) => d.uri === importsUri).pop()!;
        const unused = latest.diagnostics.find((d) => d.code === 'QV303') as unknown as { tags?: number[] };
        expect(unused.tags).toEqual([1]); // DiagnosticTag.Unnecessary
        expect(latest.diagnostics.map((d) => d.code)).toContain('QV301');
    });
});
