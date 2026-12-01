import { describe, expect, it } from 'vitest';
import { LexError, matchBrackets, tokenize } from '../src/core/lexer';

const kinds = (src: string) =>
    tokenize(src)
        .filter((t) => t.kind !== 'newline')
        .map((t) => `${t.kind}:${t.text}`);

describe('lexer', () => {
    it('lexes attached specifiers as one token', () => {
        expect(kinds('Foo<public>()<suspends>:void')).toEqual([
            'ident:Foo',
            'specifier:<public>',
            'open:(',
            'close:)',
            'specifier:<suspends>',
            'op::',
            'ident:void',
        ]);
    });

    it('treats spaced < as less-than', () => {
        expect(kinds('A < B')).toEqual(['ident:A', 'op:<', 'ident:B']);
        expect(kinds('A<=B')).toEqual(['ident:A', 'op:<=', 'ident:B']);
    });

    it('lexes specifiers with arguments and after keywords', () => {
        expect(kinds('x<scoped {MyGame}>:texture')[1]).toBe('specifier:<scoped {MyGame}>');
        expect(kinds('var<private> X:int')[1]).toBe('specifier:<private>');
    });

    it('lexes operator names', () => {
        expect(kinds("operator'+'<public>(L:int)")[0]).toBe("ident:operator'+'");
        expect(kinds("prefix'-'(X:int)")[0]).toBe("ident:prefix'-'");
    });

    it('lexes using paths and qualifiers', () => {
        expect(kinds('using { /Verse.org/Simulation }')).toEqual([
            'ident:using',
            'open:{',
            'path:/Verse.org/Simulation',
            'close:}',
        ]);
        expect(kinds('(/Verse.org/X:)Name')).toEqual(['open:(', 'path:/Verse.org/X', 'op::', 'close:)', 'ident:Name']);
        expect(kinds('using { /MyProject@fortnite.com/Lib }')[2]).toBe('path:/MyProject@fortnite.com/Lib');
    });

    it('does not treat division as a path', () => {
        expect(kinds('X / Y')).toEqual(['ident:X', 'op:/', 'ident:Y']);
    });

    it('lexes strings with nested interpolation', () => {
        const toks = tokenize('Print("A {Foo("x{1}")} B")');
        const str = toks.find((t) => t.kind === 'string')!;
        expect(str.text).toBe('"A {Foo("x{1}")} B"');
        expect(str.interps).toEqual([[4, 15]]);
    });

    it('lexes nested block comments and indented comments', () => {
        expect(kinds('<# a <# b #> c #> X')).toEqual(['blockComment:<# a <# b #> c #>', 'ident:X']);
        const t = tokenize('<#>\n    one\n    two\nX');
        expect(t[0].kind).toBe('blockComment');
        expect(t[0].text).toBe('<#>\n    one\n    two');
        expect(kinds('<#>\n    one\nX').pop()).toBe('ident:X');
    });

    it('lexes numbers, ranges and chars', () => {
        expect(kinds('0..10')).toEqual(['number:0', 'op:..', 'number:10']);
        expect(kinds('1.5e3 0xFF')).toEqual(['number:1.5e3', 'number:0xFF']);
        expect(kinds("'a'")).toEqual(["char:'a'"]);
    });

    it('records preceding whitespace and positions', () => {
        const t = tokenize('A\r\n    B');
        const b = t.find((x) => x.text === 'B')!;
        expect(b.ws).toBe('    ');
        expect(b.line).toBe(1);
        expect(b.col).toBe(4);
    });

    it('fails on unterminated constructs and bad brackets', () => {
        expect(() => tokenize('"abc')).toThrow(LexError);
        expect(() => tokenize('<# abc')).toThrow(LexError);
        expect(() => matchBrackets(tokenize('Foo(]'))).toThrow(LexError);
        expect(() => matchBrackets(tokenize('Foo('))).toThrow(LexError);
    });
});
