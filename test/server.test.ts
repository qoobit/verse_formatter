/**
 * End-to-end test of the bundled language server (dist/server.js) over stdio JSON-RPC.
 * Run `npm run build` first; the suite is skipped if the bundle is missing.
 */
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    createMessageConnection,
    MessageConnection,
    StreamMessageReader,
    StreamMessageWriter,
} from 'vscode-jsonrpc/node';

const serverPath = path.join(__dirname, '..', 'dist', 'server.js');
const uri = 'file:///c%3A/test/sample.verse';
const text = 'GameManager := class():\n  @editable Btn : button_device = button_device{}\n  OnBegin<override>()<suspends>:void=\n    Print("hi")\n';

describe.skipIf(!fs.existsSync(serverPath))('language server', () => {
    let proc: ChildProcess;
    let conn: MessageConnection;
    const diagnostics: Array<{ uri: string; diagnostics: Array<{ code: string; data?: unknown }> }> = [];
    let diagnosticsArrived: () => void;
    const gotDiagnostics = new Promise<void>((r) => (diagnosticsArrived = r));

    beforeAll(async () => {
        proc = spawn(process.execPath, [serverPath, '--stdio'], { stdio: 'pipe' });
        conn = createMessageConnection(new StreamMessageReader(proc.stdout!), new StreamMessageWriter(proc.stdin!));
        conn.onNotification('textDocument/publishDiagnostics', (p) => {
            diagnostics.push(p);
            if (p.diagnostics.length > 0) diagnosticsArrived();
        });
        conn.onRequest('workspace/configuration', (p: { items: unknown[] }) =>
            p.items.map(() => ({ format: { enable: true }, lint: { enable: true } })),
        );
        conn.onRequest('client/registerCapability', () => null);
        conn.onNotification('window/logMessage', () => undefined);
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
});
