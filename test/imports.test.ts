import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDigest, SymbolIndex } from '../src/core/imports/digest';
import { analyzeImports, collectDefinitions, ImportContext } from '../src/core/imports/analyze';
import { insertUsings } from '../src/core/imports/apply';
import { formatVerse } from '../src/core/formatter';
import { lintVerse } from '../src/core/linter';
import { VerseProjects } from '../src/node/verseProject';
import { DIGESTS, EXAMPLE_EXPECTED, EXAMPLE_INPUT, writeDigests } from './helpers/digests';

const index = SymbolIndex.fromDigests(DIGESTS);
const ctx: ImportContext = { index, packagePath: '/someone@example.com/Game' };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qv-imports-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
/** The made-up digests on disk, in UEFN's Verse/UnrealEngine/Fortnite folder layout. */
const digestDir = writeDigests(path.join(tmp, 'digests'));

describe('digest parsing', () => {
    it('reads module paths from comments, qualifiers and nesting', () => {
        expect(index.errors).toEqual([]);
        expect(index.modulesFor('vec3').sort()).toEqual(['/UnrealEngine.com/Temporary/Math', '/Verse.org/Math']);
        expect(index.modulesFor('motion_step')).toEqual(['/Verse.org/Scene/Motion']);
        expect(index.modulesFor('node')).toEqual(['/Verse.org/Scene']);
        expect(index.modulesFor('Print')).toEqual(['/Verse.org/Verse']); // logger.Print is a class member
        expect(index.modulesFor('base_gadget')).toEqual(['/Fortnite.com/Gadgets']);
    });

    it('records extension methods and hides internal names', () => {
        expect(index.modulesFor('GetRoot')).toEqual(['/Fortnite.com/Gadgets']);
        expect(index.modulesFor('Move')).toEqual(['/Verse.org/Scene']);
        expect(index.modulesFor('hidden_thing')).toEqual([]);
    });

    it('records the fields of each type', () => {
        expect([...index.membersOf('/Verse.org/Math', 'vec3')!]).toEqual(['Left', 'Up', 'Forward']);
        expect([...index.membersOf('/UnrealEngine.com/Temporary/Math', 'vec3')!]).toEqual(['X', 'Y', 'Z']);
    });

    it('marks deprecated members', () => {
        const time = parseDigest(DIGESTS[0]).find((m) => m.path === '/Verse.org/Time')!;
        expect(time.members.get('OldWait')).toBe(true);
        expect(time.members.get('Wait')).toBe(false);
    });

    it('reads the build a digest was generated from', () => {
        const withBuild = SymbolIndex.fromDigests([{ ...DIGESTS[0], text: '<#\nGenerated from build: ++Fortnite+Release-1.0-CL-42\n#>\n' + DIGESTS[0].text }]);
        expect(withBuild.build).toBe('++Fortnite+Release-1.0-CL-42');
    });
});

describe('import analysis', () => {
    it('finds the module for the example file, using archetype fields to choose between two vec3s', () => {
        const a = analyzeImports(EXAMPLE_INPUT, ctx);
        expect(a.missing.map((m) => m.path)).toEqual(['/Verse.org/Math']);
        expect(a.missing[0].names.map((n) => n.name).sort()).toEqual(['pose', 'vec3']);
        expect(a.ambiguous).toEqual([]);
    });

    it('reports a name it cannot place and adds nothing for it', () => {
        const a = analyzeImports('F():void =\n    X := vec3{}\n', ctx);
        expect(a.missing).toEqual([]);
        expect(a.ambiguous.map((x) => [x.name, x.candidates.sort()])).toEqual([['vec3', ['/UnrealEngine.com/Temporary/Math', '/Verse.org/Math']]]);
    });

    it('settles an ambiguous name once a module that provides it is imported', () => {
        const a = analyzeImports('using { /UnrealEngine.com/Temporary/Math }\nF():void =\n    X := vec3{}\n', ctx);
        expect(a.missing).toEqual([]);
        expect(a.ambiguous).toEqual([]);
    });

    it('ignores members, named arguments, qualified names and local definitions', () => {
        const src = [
            'using { /Verse.org/Time }',
            'pose := class:',
            '    Wait():void = {}',
            'F(Target:node):void =',
            '    Target.Move(X)',
            '    Y := (/Verse.org/Dice:)Roll(0, 1)',
            '',
        ].join('\n');
        const a = analyzeImports(src, ctx);
        // `node`, and `Move` because Target is a node; not Wait, pose, Roll or the field labels.
        expect(a.missing.map((m) => m.path)).toEqual(['/Verse.org/Scene']);
        expect(a.missing[0].names.map((n) => n.name)).toEqual(['node', 'Move']);
    });

    it('finds the module of an extension method called on a value whose type the file states', () => {
        // Move is an extension on node (/Verse.org/Scene); gadget_part inherits from node.
        const src = 'using { /Fortnite.com/Gadgets }\nF():void =\n    P := gadget_part{}\n    P.Move(X)\n';
        const a = analyzeImports(src, ctx);
        expect(a.missing.map((m) => [m.path, m.names.map((n) => n.name)])).toEqual([['/Verse.org/Scene', ['Move']]]);
        expect(a.missing[0].names[0].token.line).toBe(3);
    });

    it('follows inheritance and names reused with several types in different branches', () => {
        const src = [
            'using { /Fortnite.com/Gadgets }',
            'F(Pick:int):void =',
            '    if (Pick = 0):',
            '        P := gadget_part{}',
            '        P.Move(X)',
            '    else:',
            '        P := gadget_arm{}',
            '        P.Move(X)',
            '',
        ].join('\n');
        expect(analyzeImports(src, ctx).missing.map((m) => m.path)).toEqual(['/Verse.org/Scene']);
    });

    it('does not import for a method call when the type is unknown or has its own method', () => {
        const unknown = 'using { /Fortnite.com/Gadgets }\nF():void =\n    P := MakePart()\n    P.Move(X)\n';
        expect(analyzeImports(unknown, ctx).missing).toEqual([]);
        const own = 'using { /Fortnite.com/Gadgets }\nF(G:base_gadget):void =\n    G.Move(3)\n';
        expect(analyzeImports(own, ctx).missing).toEqual([]);
        const mixed = 'using { /Fortnite.com/Gadgets }\nF():void =\n    P := gadget_part{}\n    P := base_gadget{}\n    P.Move(X)\n';
        expect(analyzeImports(mixed, ctx).missing).toEqual([]);
    });

    it('treats names defined in sibling files as local', () => {
        const a = analyzeImports('F():void =\n    X := pose{}\n', { ...ctx, externalDefinitions: new Set(['pose']) });
        expect(a.missing).toEqual([]);
    });

    it('does not import for methods inherited from a parent class', () => {
        // GetPose is a base_gadget method and also a function in /Fortnite.com/Characters.
        const src = 'using { /Fortnite.com/Gadgets }\nd := class(base_gadget):\n    F():void =\n        GetPose()\n';
        expect(analyzeImports(src, ctx).missing).toEqual([]);
    });

    it('finds names inside string interpolation and attributes', () => {
        const src = 'd := class:\n    @tunable\n    X:int = 1\n    F():void =\n        Print("{Roll(0, 1)}")\n';
        expect(analyzeImports(src, ctx).missing.map((m) => m.path)).toEqual(['/Verse.org/Dice', '/Verse.org/Time']);
    });

    it('lists imports that provide nothing used, but not unknown modules', () => {
        const src = 'using { /UnrealEngine.com/Temporary/Logging }\nusing { /Verse.org/Dice }\nusing { /Some.com/Unknown }\nF():void =\n    Print("{Roll(0, 1)}")\n';
        expect(analyzeImports(src, ctx).unused.map((u) => u.path)).toEqual(['/UnrealEngine.com/Temporary/Logging']);
    });

    it('does not judge unused imports when a relative using is present', () => {
        expect(analyzeImports('using { /Verse.org/Dice }\nusing { MyModule }\n', ctx).unused).toEqual([]);
    });

    it('collects definitions for sibling files', () => {
        expect([...collectDefinitions('my_thing := class:\n    Go(A:int):void = {}\n')].sort()).toEqual(['A', 'Go', 'my_thing']);
    });
});

describe('inserting usings', () => {
    it('uncomments a commented-out using', () => {
        expect(insertUsings('using { /A }\n# using { /B }\n\nX := 1\n', ['/B'])).toBe('using { /A }\nusing { /B }\n\nX := 1\n');
    });

    it('appends to the first block of usings', () => {
        expect(insertUsings('using { /A }\nusing { /C }\n\nusing { /D }\nX := 1\n', ['/B'])).toBe(
            'using { /A }\nusing { /C }\nusing { /B }\n\nusing { /D }\nX := 1\n',
        );
    });

    it('adds a block at the top when there are no usings, keeping CRLF and BOM', () => {
        expect(insertUsings('﻿X := 1\r\n', ['/B'])).toBe('﻿using { /B }\r\n\r\nX := 1\r\n');
    });

    it('does not uncomment an indented comment', () => {
        expect(insertUsings('using { /A }\nm := module:\n    # using { /B }\n', ['/B'])).toBe('using { /A }\nusing { /B }\nm := module:\n    # using { /B }\n');
    });
});

describe('formatting with imports', () => {
    it('adds the missing import and formats the example', () => {
        const r = formatVerse(EXAMPLE_INPUT, {}, ctx);
        expect(r.error).toBeUndefined();
        expect(r.text).toBe(EXAMPLE_EXPECTED);
        expect(formatVerse(r.text, {}, ctx).text).toBe(r.text);
    });

    it('sorts an appended using into place', () => {
        const r = formatVerse('using { /Verse.org/Time }\nusing { /Fortnite.com/Gadgets }\nF():void =\n    X := Roll(0, 1)\n', {}, ctx);
        expect(r.text).toBe('using { /Fortnite.com/Gadgets }\nusing { /Verse.org/Dice }\nusing { /Verse.org/Time }\n\nF():void =\n    X := Roll(0, 1)\n');
    });

    it('does nothing to imports without a context or with the option off', () => {
        const added = /^using \{ \/Verse\.org\/Math \}/m;
        expect(formatVerse(EXAMPLE_INPUT).text).not.toMatch(added);
        expect(formatVerse(EXAMPLE_INPUT, { addMissingImports: false }, ctx).text).not.toMatch(added);
    });

    it('leaves a file that cannot be tokenized alone', () => {
        expect(formatVerse('F():void =\n    X := pose{\n', {}, ctx).error).toBeDefined();
    });
});

describe('import diagnostics', () => {
    it('reports missing, ambiguous and unused imports with fixes', () => {
        const src = 'using { /UnrealEngine.com/Temporary/Logging }\nF():void =\n    A := Roll(0, 1)\n    B := vec3{}\n';
        const diags = lintVerse(src, { imports: ctx }).filter((d) => d.code.startsWith('QV3'));
        const byCode = (c: string) => diags.filter((d) => d.code === c);

        const missing = byCode('QV301');
        expect(missing).toHaveLength(1);
        expect(missing[0].range.start).toEqual({ line: 2, character: 9 });
        expect(missing[0].fixes![0].edits).toEqual([
            { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } }, newText: 'using { /Verse.org/Dice }\n' },
        ]);

        expect(byCode('QV302')[0].fixes!.map((f) => f.title).sort()).toEqual([
            "Add 'using { /UnrealEngine.com/Temporary/Math }'",
            "Add 'using { /Verse.org/Math }'",
        ]);

        const unused = byCode('QV303');
        expect(unused).toHaveLength(1);
        expect(unused[0].unnecessary).toBe(true);
        expect(unused[0].severity).toBe('hint');
    });

    it('reports nothing without digests', () => {
        expect(lintVerse('F():void =\n    A := Roll(0, 1)\n').filter((d) => d.code.startsWith('QV3'))).toEqual([]);
    });
});

describe('finding digests for a UEFN project', () => {
    const content = path.join(tmp, 'Game', 'Content');
    const projectsRoot = path.join(tmp, 'VerseProject');
    fs.mkdirSync(content, { recursive: true });
    fs.writeFileSync(path.join(content, 'thing.verse'), 'shared_thing := class:\n');
    const vdir = path.join(projectsRoot, 'Game', 'vproject');
    fs.mkdirSync(vdir, { recursive: true });
    const pkg = (name: string, dirPath: string, versePath: string, role: string, deps: string[] = []) => ({
        desc: { name, dirPath: dirPath.replace(/\\/g, '/'), settings: { versePath, role, dependencyPackages: deps } },
    });
    fs.writeFileSync(
        path.join(vdir, 'Game.vproject'),
        '﻿' +
            JSON.stringify({
                packages: [
                    pkg('game', content, '/someone@example.com/Game', 'Source', ['Verse', 'Fortnite']),
                    pkg('Verse', path.join(digestDir, 'Verse'), '/Verse.org', 'External'),
                    pkg('UnrealEngine', path.join(digestDir, 'UnrealEngine'), '/UnrealEngine.com', 'External', ['Verse']),
                    pkg('Fortnite', path.join(digestDir, 'Fortnite'), '/Fortnite.com', 'External', ['UnrealEngine', 'Verse']),
                ],
            }),
    );

    it("uses the vproject that contains the file, with its dependencies' digests", () => {
        const found = new VerseProjects({ projectsRoot }).importContext(path.join(content, 'sub', 'a.verse'))!;
        expect(found.project.origin).toBe('vproject');
        expect(found.context.packagePath).toBe('/someone@example.com/Game');
        expect(found.project.digests.map((d) => path.basename(d.file)).sort()).toEqual([
            'Fortnite.digest.verse',
            'UnrealEngine.digest.verse',
            'Verse.digest.verse',
        ]);
        expect(found.context.externalDefinitions?.has('shared_thing')).toBe(true);
        expect(found.context.index.modulesFor('base_gadget')).toEqual(['/Fortnite.com/Gadgets']);
    });

    it('accepts a digest folder or a VerseProject folder as a configured path', () => {
        const projects = new VerseProjects({ projectsRoot: path.join(tmp, 'none') });
        const outside = path.join(tmp, 'elsewhere.verse');
        const viaFolder = projects.importContext(outside, [digestDir])!;
        expect(viaFolder.project.origin).toBe('fallback');
        expect(viaFolder.context.index.modulesFor('vec3')).toHaveLength(2);
        const viaProject = projects.importContext(outside, [path.join(projectsRoot, 'Game')])!;
        expect(viaProject.context.index.modulesFor('base_gadget')).toEqual(['/Fortnite.com/Gadgets']);
    });
});

describe('finding digests outside a UEFN project', () => {
    const outside = path.join(tmp, 'loose.verse');

    // A machine with two UEFN projects: an old one (old folder layout) and a newer one.
    const projectsRoot = path.join(tmp, 'Machine', 'VerseProject');
    writeDigests(path.join(projectsRoot, 'OldProject'), 100);
    writeDigests(path.join(projectsRoot, 'NewProject', 'Digests', 'BuiltIn'), 900);

    it('uses the newest UEFN digests on this machine, in either folder layout', () => {
        const found = new VerseProjects({ projectsRoot }).importContext(outside)!;
        expect(found.project.origin).toBe('local');
        expect(found.project.build).toContain('CL-900');
        expect(found.context.index.modulesFor('base_gadget')).toEqual(['/Fortnite.com/Gadgets']);
    });

    it('prefers digests in the workspace, such as the "Built-in Digests" folder or a copy in the repository', () => {
        const projects = new VerseProjects({ projectsRoot });
        const builtIn = writeDigests(path.join(tmp, 'ws1', 'BuiltIn'), 500);
        const viaBuiltIn = projects.importContext(outside, [], [builtIn])!;
        expect(viaBuiltIn.project.origin).toBe('workspace');
        expect(viaBuiltIn.project.build).toContain('CL-500');

        const repo = path.join(tmp, 'repo');
        fs.mkdirSync(path.join(repo, 'third_party', 'digests'), { recursive: true });
        fs.writeFileSync(path.join(repo, 'third_party', 'digests', 'Verse.digest.verse'), DIGESTS[0].text);
        const viaRepo = projects.importContext(outside, [], [repo])!;
        expect(viaRepo.project.origin).toBe('workspace');
        expect(viaRepo.context.index.modulesFor('vec3')).toEqual(['/Verse.org/Math']);
    });

    it('puts the configured digest paths before the workspace and the machine', () => {
        const found = new VerseProjects({ projectsRoot }).importContext(outside, [digestDir], [writeDigests(path.join(tmp, 'ws2'), 700)])!;
        expect(found.project.origin).toBe('fallback');
    });

    it('finds nothing without UEFN, workspace digests or configured paths', () => {
        expect(new VerseProjects({ projectsRoot: path.join(tmp, 'none') }).importContext(outside, [], [path.join(tmp, 'empty')])).toBeUndefined();
    });
});
