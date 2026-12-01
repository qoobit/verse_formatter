import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { formatEdits, formatVerse } from '../src/core/formatter';
import { FormatOptions } from '../src/core/options';

const fmt = (src: string, opts?: Partial<FormatOptions>) => {
    const r = formatVerse(src, opts);
    expect(r.error).toBeUndefined();
    return r.text;
};

describe('formatter fixtures', () => {
    const dir = path.join(__dirname, 'fixtures', 'format');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.input.verse'))) {
        it(file, () => {
            const input = fs.readFileSync(path.join(dir, file), 'utf8');
            const expected = fs.readFileSync(path.join(dir, file.replace('.input.', '.expected.')), 'utf8');
            const out = fmt(input);
            expect(out).toBe(expected);
            expect(fmt(out)).toBe(out); // idempotent
        });
    }
});

describe('indentation', () => {
    it('normalizes 2-space and tab indentation to 4 spaces', () => {
        expect(fmt('a := class:\n  X:int = 1\n  F():void =\n    Print("x")\n', { blankLinesBetweenFunctions: 0 })).toBe(
            'a := class:\n    X:int = 1\n    F():void =\n        Print("x")\n',
        );
        expect(fmt('a := class:\n\tX:int = 1\n')).toBe('a := class:\n    X:int = 1\n');
    });

    it('keeps block structure when dedenting several levels', () => {
        const src = 'A():void =\n   if (X):\n         Y()\n   Z()\nB():void = {}\n';
        expect(fmt(src, { blankLinesBetweenFunctions: 0 })).toBe('A():void =\n    if (X):\n        Y()\n    Z()\nB():void = {}\n');
    });

    it('indents continuation lines inside brackets', () => {
        expect(fmt('X := array{\n1,\n  2}\n')).toBe('X := array{\n    1,\n    2}\n');
        expect(fmt('Foo(\n        A,\n  B\n)\n')).toBe('Foo(\n    A,\n    B\n)\n');
    });

    it('keeps nested colon blocks inside braces', () => {
        const src = 'F():void = {\n  if:\n    A\n  then:\n    B\n}\n';
        expect(fmt(src)).toBe('F():void = {\n    if:\n        A\n    then:\n        B\n}\n');
    });

    it('places comment lines without disturbing structure', () => {
        const src = 'F():void =\n    A()\n  # odd comment\n    B()\n';
        expect(fmt(src)).toBe('F():void =\n    A()\n# odd comment\n    B()\n');
    });

    it('re-indents the inner lines of an indented <#> comment', () => {
        const src = 'a := class:\n  <#>\n      inner\n  X:int = 1\n';
        expect(fmt(src)).toBe('a := class:\n    <#>\n        inner\n    X:int = 1\n');
    });
});

describe('spacing', () => {
    it.each([
        ['X : int = 5', 'X:int = 5'],
        ['X:=5', 'X := 5'],
        ['X:int=5', 'X:int = 5'],
        ['F(A : int,B:float):void=A', 'F(A:int, B:float):void = A'],
        ['F( A, B )', 'F(A, B)'],
        ['X := 4+(2*(A+B))', 'X := 4 + (2 * (A + B))'],
        ['X := -1', 'X := -1'],
        ['set X = -Y*2', 'set X = -Y * 2'],
        ['if(A<B and C>=D) then E', 'if (A < B and C >= D) then E'],
        ['for(I:=0..N-1):', 'for (I := 0..N - 1):'],
        ['X:?agent = false', 'X:?agent = false'],
        ['X:[]?thing = array{}', 'X:[]?thing = array{}'],
        ['if (Y := X?):', 'if (Y := X?):'],
        ['M:[string]int = map{"a" => 1}', 'M:[string]int = map{"a" => 1}'],
        ['Foo<public>(X:t where t:type):t = X', 'Foo<public>(X:t where t:type):t = X'],
        ['F(Cb:type {_(:float):void}):void', 'F(Cb:type {_(:float):void}):void'],
        ['(/Verse.org/X:)Name<public>:int = external {}', '(/Verse.org/X:)Name<public>:int = external {}'],
        ['using {/Verse.org/Simulation}', 'using { /Verse.org/Simulation }'],
        ['spawn{F()}', 'spawn { F() }'],
        ['X := my_class{A := 1,B := 2}', 'X := my_class{A := 1, B := 2}'],
        ['Player.Hide()', 'Player.Hide()'],
        ['X := Find[A ]', 'X := Find[A]'],
        ['Print("a  b {X+1}")', 'Print("a  b {X+1}")'],
        ['X := 1 # comment', 'X := 1 # comment'],
        ['X := 1# comment', 'X := 1 # comment'],
        ["X := operator'+'(A, B)", "X := operator'+'(A, B)"],
        [
            '@editable_number(float) {MinValue := option {0.0}; MaxValue := option {1.0}}',
            '@editable_number(float) {MinValue := option {0.0}; MaxValue := option {1.0}}',
        ],
    ])('%s', (input, expected) => {
        expect(fmt(input + '\n')).toBe(expected + '\n');
    });

    it('supports spaced type annotations', () => {
        expect(fmt('F(A:int):void =\n    X:int = 1\n', { typeAnnotationSpacing: 'spaced' })).toBe(
            'F(A : int) : void =\n    X : int = 1\n',
        );
    });

    it.each([
        ['var X:?agent = false', 'var X : ?agent = false'],
        ['F<public>()<suspends>:void = {}', 'F<public>()<suspends> : void = {}'],
        ['G(Cb:type {_(:float):void}, :int):void', 'G(Cb : type {_(:float) : void}, :int) : void'],
        ['(/Verse.org/X:)Name:int = 1', '(/Verse.org/X:)Name : int = 1'],
        ['Foo(X:t where t:type):t = X', 'Foo(X : t where t : type) : t = X'],
        ['for (Item:Items):', 'for (Item : Items):'],
        ['a := class(b):', 'a := class(b):'],
        ['if (X > 0):', 'if (X > 0):'],
    ])('spaced annotations: %s', (input, expected) => {
        expect(fmt(input + '\n', { typeAnnotationSpacing: 'spaced' })).toBe(expected + '\n');
    });

    it('keeps original operator spacing when operatorSpacing is off', () => {
        expect(fmt('X := A+B * C\n', { operatorSpacing: false })).toBe('X := A+B * C\n');
    });

    it('never removes the space that makes a dot-space block', () => {
        expect(fmt('spawn. F()\n')).toBe('spawn. F()\n');
    });
});

describe('rewrites', () => {
    it('sorts contiguous using blocks', () => {
        const src = 'using { /Verse.org/Simulation }\nusing { /Fortnite.com/Devices }\n\nusing { /B }\nusing { /A }\n';
        expect(fmt(src)).toBe(
            'using { /Fortnite.com/Devices }\nusing { /Verse.org/Simulation }\n\nusing { /A }\nusing { /B }\n',
        );
        expect(fmt(src, { sortUsings: false })).toBe(src);
    });

    it('splits attributes onto their own line', () => {
        expect(fmt('c := class:\n    @editable var X:int = 1 # note\n')).toBe(
            'c := class:\n    @editable\n    var X:int = 1 # note\n',
        );
        expect(fmt('@editable X:int = 1\n', { splitAttributes: false })).toBe('@editable X:int = 1\n');
    });

    it('removes empty class parens', () => {
        expect(fmt('a := class():\n    X:int = 1\n')).toBe('a := class:\n    X:int = 1\n');
        expect(fmt('a := class<concrete>():\n    X:int = 1\n')).toBe('a := class<concrete>:\n    X:int = 1\n');
        expect(fmt('a := class(b):\n    X:int = 1\n')).toBe('a := class(b):\n    X:int = 1\n');
        expect(fmt('a := class():\n    X:int = 1\n', { removeEmptyClassParens: false })).toBe(
            'a := class():\n    X:int = 1\n',
        );
    });
});

describe('blankLinesBetweenFunctions', () => {
    it('separates stacked functions by default', () => {
        const src = 'c := class:\n    A():void =\n        X()\n    B():void =\n        Y()\n    C():int = 1\n';
        expect(fmt(src)).toBe('c := class:\n    A():void =\n        X()\n\n    B():void =\n        Y()\n\n    C():int = 1\n');
    });

    it('does not add a blank line right after the block header', () => {
        expect(fmt('c := class:\n    A():void = {}\n')).toBe('c := class:\n    A():void = {}\n');
    });

    it('keeps doc comments and attributes attached to the function', () => {
        const src = 'c := class:\n    X:int = 0\n    # Docs\n    @experimental\n    A():void =\n        Y()\n    Z:int = 1\n';
        expect(fmt(src)).toBe(
            'c := class:\n    X:int = 0\n\n    # Docs\n    @experimental\n    A():void =\n        Y()\n\n    Z:int = 1\n',
        );
    });

    it('separates functions from neighbouring fields and top-level code', () => {
        expect(fmt('X:int = 0\nF():void = {}\nY:int = 1\n')).toBe('X:int = 0\n\nF():void = {}\n\nY:int = 1\n');
    });

    it('ignores declarations without a body, calls, and parametric types', () => {
        const iface = 'i := interface:\n    A():void\n    B():void\n';
        expect(fmt(iface)).toBe(iface);
        const calls = 'F():void =\n    Print("a")\n    Print("b")\n';
        expect(fmt(calls)).toBe(calls);
        const types = 'X:int = 0\nmy_box(t:type) := class:\n    V:t\n';
        expect(fmt(types)).toBe(types);
    });

    it('handles extension methods and nested blocks', () => {
        const src = '(V:vector3).A():float = V.X\n(V:vector3).B():float = V.Y\n';
        expect(fmt(src)).toBe('(V:vector3).A():float = V.X\n\n(V:vector3).B():float = V.Y\n');
        const nested = 'F():void =\n    if (X):\n        Y()\n    Z()\nG():void = {}\n';
        expect(fmt(nested)).toBe('F():void =\n    if (X):\n        Y()\n    Z()\n\nG():void = {}\n');
    });

    it('keeps existing extra blank lines and can be turned off', () => {
        const src = 'A():void = {}\n\n\nB():void = {}\nC():void = {}\n';
        expect(fmt(src)).toBe('A():void = {}\n\n\nB():void = {}\n\nC():void = {}\n');
        expect(fmt(src, { blankLinesBetweenFunctions: 0 })).toBe(src);
        expect(fmt('A():void = {}\nB():void = {}\n', { blankLinesBetweenFunctions: 2 })).toBe('A():void = {}\n\n\nB():void = {}\n');
    });
});

describe('blankLinesBetweenAttributedVariables', () => {
    it('separates variables with attributes but keeps plain ones stacked', () => {
        const src = [
            'c := class(creative_device):',
            '    @editable A:button_device = button_device{}',
            '    @editable',
            '    B:timer_device = timer_device{}',
            '    var X:int = 0',
            '    var Y:int = 0',
            '',
        ].join('\n');
        expect(fmt(src)).toBe(
            [
                'c := class(creative_device):',
                '    @editable',
                '    A:button_device = button_device{}',
                '',
                '    @editable',
                '    B:timer_device = timer_device{}',
                '',
                '    var X:int = 0',
                '    var Y:int = 0',
                '',
            ].join('\n'),
        );
    });

    it('keeps doc comments and multiple attributes attached', () => {
        const src = [
            'c := class:',
            '    X:int = 0',
            '    # Speed in m/s',
            '    @editable_number(float) {MinValue := option {0.0}}',
            '    @experimental',
            '    Speed:float = 1.0',
            '    Y:int = 0',
            '',
        ].join('\n');
        expect(fmt(src)).toBe(
            [
                'c := class:',
                '    X:int = 0',
                '',
                '    # Speed in m/s',
                '    @editable_number(float) {MinValue := option {0.0}}',
                '    @experimental',
                '    Speed:float = 1.0',
                '',
                '    Y:int = 0',
                '',
            ].join('\n'),
        );
    });

    it('works when attributes stay on the same line', () => {
        const src = 'c := class:\n    @editable A:int = 1\n    @editable B:int = 2\n';
        expect(fmt(src, { splitAttributes: false })).toBe('c := class:\n    @editable A:int = 1\n\n    @editable B:int = 2\n');
    });

    it('can be turned off independently of function spacing', () => {
        const src = 'c := class:\n    @editable\n    A:int = 1\n    @editable\n    B:int = 2\n    F():void = {}\n';
        expect(fmt(src, { blankLinesBetweenAttributedVariables: 0 })).toBe(
            'c := class:\n    @editable\n    A:int = 1\n    @editable\n    B:int = 2\n\n    F():void = {}\n',
        );
    });
});

describe('whitespace and line endings', () => {
    it('preserves CRLF line endings', () => {
        expect(fmt('a := class:\r\n  X:int=1\r\n')).toBe('a := class:\r\n    X:int = 1\r\n');
    });

    it('collapses blank lines and trims leading/trailing ones', () => {
        expect(fmt('\n\nA := 1\n\n\n\n\nB := 2\n\n\n')).toBe('A := 1\n\n\nB := 2\n');
        expect(fmt('A := 1\n\n\nB := 2\n', { maxBlankLines: 1 })).toBe('A := 1\n\nB := 2\n');
    });

    it('trims trailing whitespace including in comments', () => {
        expect(fmt('A := 1   \n# note   \n')).toBe('A := 1\n# note\n');
    });

    it('adds a final newline and preserves a BOM', () => {
        expect(fmt('A := 1')).toBe('A := 1\n');
        expect(fmt('﻿A := 1')).toBe('﻿A := 1\n');
    });
});

describe('safety', () => {
    it('refuses to format unbalanced input', () => {
        const r = formatVerse('F(:void =\n  X()\n');
        expect(r.error).toBeDefined();
        expect(r.text).toBe('F(:void =\n  X()\n');
    });

    it('refuses to format unterminated strings', () => {
        expect(formatVerse('X := "abc\n').error).toBeDefined();
    });
});

describe('formatEdits', () => {
    const src = 'A:int=1\nB:int = 2\nC:int=3\n';

    it('returns minimal line edits', () => {
        const { edits } = formatEdits(src);
        expect(edits.map((e) => [e.oldStartLine, e.oldEndLine, e.newText])).toEqual([
            [0, 1, 'A:int = 1\n'],
            [2, 3, 'C:int = 3\n'],
        ]);
    });

    it('limits edits to a range', () => {
        const { edits } = formatEdits(src, undefined, { startLine: 2, endLine: 2 });
        expect(edits.map((e) => e.newText)).toEqual(['C:int = 3\n']);
    });
});
