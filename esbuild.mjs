import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const common = {
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    sourcemap: !production,
    minify: production,
    sourcesContent: false,
    logLevel: 'info',
};

const builds = [
    { ...common, entryPoints: ['src/client/extension.ts'], outfile: 'dist/client.js', external: ['vscode'] },
    { ...common, entryPoints: ['src/server/server.ts'], outfile: 'dist/server.js' },
    { ...common, entryPoints: ['src/cli.ts'], outfile: 'dist/cli.js', banner: { js: '#!/usr/bin/env node' } },
];

if (watch) {
    for (const b of builds) (await esbuild.context(b)).watch();
} else {
    await Promise.all(builds.map((b) => esbuild.build(b)));
}
