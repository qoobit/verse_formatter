import * as vscode from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';

const EXTENSION_ID = 'qoobit.verse-formatter';
const PROMPT_DISMISSED_KEY = 'qoobitVerse.defaultFormatterPromptDismissed';

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
    const serverModule = context.asAbsolutePath('dist/server.js');
    const serverOptions: ServerOptions = {
        run: { module: serverModule, transport: TransportKind.ipc },
        debug: { module: serverModule, transport: TransportKind.ipc, options: { execArgv: ['--nolazy', '--inspect=6011'] } },
    };
    const clientOptions: LanguageClientOptions = {
        documentSelector: [
            { scheme: 'file', language: 'verse' },
            { scheme: 'untitled', language: 'verse' },
        ],
        synchronize: { configurationSection: 'qoobitVerse' },
    };

    client = new LanguageClient('qoobitVerse', 'QOOBIT Verse Formatter', serverOptions, clientOptions);
    await client.start();

    context.subscriptions.push(
        vscode.commands.registerCommand('qoobitVerse.setAsDefaultFormatter', setAsDefaultFormatter),
        vscode.commands.registerCommand('qoobitVerse.addMissingImports', () =>
            vscode.commands.executeCommand('editor.action.sourceAction', { kind: 'source.addMissingImports', apply: 'first' }),
        ),
        vscode.commands.registerCommand('qoobitVerse.restartServer', async () => {
            await client?.restart();
            void vscode.window.showInformationMessage('QOOBIT Verse language server restarted.');
        }),
    );

    void maybePromptDefaultFormatter(context);
}

export async function deactivate(): Promise<void> {
    await client?.stop();
}

async function setAsDefaultFormatter(): Promise<void> {
    await vscode.workspace
        .getConfiguration('editor', { languageId: 'verse' })
        .update('defaultFormatter', EXTENSION_ID, vscode.ConfigurationTarget.Global, true);
    void vscode.window.showInformationMessage('QOOBIT Verse Formatter is now the default formatter for Verse files.');
}

async function maybePromptDefaultFormatter(context: vscode.ExtensionContext): Promise<void> {
    if (!vscode.workspace.getConfiguration('qoobitVerse').get<boolean>('promptDefaultFormatter', true)) return;
    if (context.globalState.get<boolean>(PROMPT_DISMISSED_KEY)) return;
    const current = vscode.workspace.getConfiguration('editor', { languageId: 'verse' }).get<string>('defaultFormatter');
    if (current === EXTENSION_ID) return;

    const choice = await vscode.window.showInformationMessage(
        current
            ? `Verse files are formatted by '${current}'. Use QOOBIT Verse Formatter instead?`
            : 'Use QOOBIT Verse Formatter as the default formatter for Verse files?',
        'Yes',
        'Not now',
        "Don't ask again",
    );
    if (choice === 'Yes') await setAsDefaultFormatter();
    else if (choice === "Don't ask again") await context.globalState.update(PROMPT_DISMISSED_KEY, true);
}
