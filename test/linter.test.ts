import { describe, expect, it } from 'vitest';
import { lintVerse, LintDiagnostic } from '../src/core/linter';
import { toPascalCase, toSnakeCase } from '../src/core/linter/case';

const codes = (src: string, rules?: Record<string, 'off' | 'hint' | 'info' | 'warning' | 'error'>) =>
    lintVerse(src, { rules }).map((d) => `${d.code}@${d.range.start.line + 1}:${d.range.start.character + 1}`);

const find = (ds: LintDiagnostic[], code: string) => ds.filter((d) => d.code === code);

/** Apply a fix's edits to a single-line-edit-friendly source. */
function applyFix(src: string, d: LintDiagnostic): string {
    const lines = src.split('\n');
    const offset = (p: { line: number; character: number }) =>
        lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
    const edits = [...d.fixes![0].edits].sort((a, b) => offset(b.range.start) - offset(a.range.start));
    let out = src;
    for (const e of edits) out = out.slice(0, offset(e.range.start)) + e.newText + out.slice(offset(e.range.end));
    return out;
}

describe('case helpers', () => {
    it.each([
        ['donuts_eaten', 'DonutsEaten'],
        ['myVar', 'MyVar'],
        ['MAX_HEALTH', 'MaxHealth'],
        ['UI_root', 'UIRoot'],
    ])('toPascalCase(%s)', (a, b) => expect(toPascalCase(a)).toBe(b));

    it.each([
        ['Exercise1', 'exercise1'],
        ['GameManager', 'game_manager'],
        ['HUDElement', 'hud_element'],
    ])('toSnakeCase(%s)', (a, b) => expect(toSnakeCase(a)).toBe(b));
});

describe('naming (QV101/QV102/QV103)', () => {
    it('flags types that are not lower_snake_case', () => {
        expect(codes('GameManager := class(creative_device):\n    X:int = 1\n')).toEqual(['QV101@1:1']);
        expect(codes('Color := enum{Red, Green}\n')).toEqual(['QV101@1:1']);
        expect(codes('Thing<public> := struct<concrete>:\n    X:int = 1\n')).toEqual(['QV101@1:1']);
        expect(codes('game_manager := class(creative_device):\n    X:int = 1\n')).toEqual([]);
    });

    it('flags values, functions, parameters and fields that are not PascalCase', () => {
        const src = [
            'my_device := class(creative_device):',
            '    var player_count:int = 0',
            '    @editable',
            '    my_button:button_device = button_device{}',
            '    do_thing(agent_ref:agent):void =',
            '        local_value := 5',
            '        if (found_player := FindPlayer[]):',
            '            Print("x")',
            '        for (item : Items):',
            '            Print("y")',
            '',
        ].join('\n');
        expect(codes(src).sort()).toEqual(
            ['QV102@2:9', 'QV102@4:5', 'QV102@5:5', 'QV102@5:14', 'QV102@6:9', 'QV102@7:13', 'QV102@9:14'].sort(),
        );
    });

    it('does not flag references, calls, overrides or built-ins', () => {
        const src = [
            'my_device := class(creative_device):',
            '    OnBegin<override>()<suspends>:void =',
            '        Print("hello")',
            '        set Count = Count + 1',
            '        some_api.do_it()',
            '        X := vector3{Left := 1.0, Up := 0.0, Forward := 0.0}',
            '',
        ].join('\n');
        expect(codes(src)).toEqual([]);
    });

    it('treats type parameters and parametric types as types', () => {
        expect(codes('Send(Payload:payload where payload:type):void = {}\n')).toEqual([]);
        expect(codes('Send(Payload:t where Payload_Type:type):void = {}\n')).toEqual(['QV101@1:22']);
        expect(codes('Foo(X:thing_t where thing_t:type):void = {}\n')).toEqual(['QV103@1:21']);
        expect(codes('my_box(t:type) := class:\n    Value:t\n')).toEqual([]);
        expect(codes('MyBox(t:type) := class:\n    Value:t\n')).toEqual(['QV101@1:1']);
        // function-typed params are values
        expect(codes('Run(Callback:type {_():void}):void = {}\n')).toEqual([]);
    });

    it('ignores type aliases and modules use PascalCase', () => {
        expect(codes('int_list := []int\n')).toEqual([]);
        expect(codes('MyModule := module:\n    X:int = 1\n')).toEqual([]);
        expect(codes('my_module := module:\n    X:int = 1\n')).toEqual(['QV102@1:1']);
    });

    it('flags decorated type names', () => {
        expect(codes('thing_class := class:\n    X:int = 1\n')).toEqual(['QV103@1:1']);
        expect(codes('weapon_type := enum{Sword, Bow}\n')).toEqual(['QV103@1:1']);
    });

    it('flags enum values', () => {
        expect(codes('color := enum{COLOR_Red, COLOR_Green}\n').sort()).toEqual(
            ['QV102@1:15', 'QV102@1:26', 'QV107@1:15', 'QV107@1:26'].sort(),
        );
        expect(codes('color := enum:\n    Red\n    dark_blue # comment\n')).toEqual(['QV102@3:5']);
    });

    it('handles extension methods and qualified names', () => {
        expect(codes('(Vector:vector3).Normalize<public>():vector3 = Vector\n')).toEqual([]);
        expect(codes('(my_vec:vector3).normalize():vector3 = my_vec\n').sort()).toEqual(['QV102@1:2', 'QV102@1:18'].sort());
        expect(codes('(/Verse.org/X:)Name<public>:int = external {}\n')).toEqual([]);
    });

    it('offers a rename fix that updates all occurrences including interpolations', () => {
        const src = 'F():void =\n    my_value:int = 1\n    Print("{my_value}")\n    G(my_value)\n';
        const d = find(lintVerse(src), 'QV102')[0];
        expect(d.fixes![0].edits).toHaveLength(3);
        expect(applyFix(src, d)).toBe('F():void =\n    MyValue:int = 1\n    Print("{MyValue}")\n    G(MyValue)\n');
    });
});

describe('conventions (QV104/QV105/QV106)', () => {
    it('flags Async suffix on suspends functions', () => {
        expect(codes('DoWorkAsync()<suspends>:void = {}\n')).toEqual(['QV104@1:1']);
        expect(codes('DoWork()<suspends>:void = {}\n')).toEqual([]);
    });

    it('flags events and handlers', () => {
        expect(codes('a := class:\n    Jumped:event() = event(){}\n')).toEqual(['QV105@2:5']);
        expect(codes('a := class:\n    JumpEvent:event() = event(){}\n')).toEqual([]);
        expect(codes('F():void =\n    Button.InteractedWithEvent.Subscribe(HandlePress)\n')).toEqual(['QV105@2:42']);
        expect(codes('F():void =\n    Button.InteractedWithEvent.Subscribe(OnPress)\n')).toEqual([]);
    });

    it('interface adjective rule is off by default', () => {
        expect(codes('widget := interface:\n    F():void\n')).toEqual([]);
        expect(codes('widget := interface:\n    F():void\n', { QV106: 'info' })).toEqual(['QV106@1:1']);
        expect(codes('printable := interface:\n    F():void\n', { QV106: 'info' })).toEqual([]);
    });
});

describe('style (QV201-QV206)', () => {
    it('flags tabs and wrong indentation', () => {
        expect(codes('a := class:\n\tX:int = 1\n')).toEqual(['QV201@2:1']);
        expect(codes('a := class:\n  X:int = 1\n')).toEqual(['QV201@2:1']);
    });

    it('flags dot-space form with a fix', () => {
        const src = 'F():void =\n    spawn. Run()\n';
        const d = find(lintVerse(src), 'QV202')[0];
        expect(d).toBeDefined();
        expect(applyFix(src, d)).toBe('F():void =\n    spawn { Run() }\n');
    });

    it('flags class() with a fix', () => {
        const src = 'a := class():\n    X:int = 1\n';
        const d = find(lintVerse(src), 'QV203')[0];
        expect(applyFix(src, d)).toBe('a := class:\n    X:int = 1\n');
    });

    it('flags attributes on the same line with a fix', () => {
        const src = 'a := class:\n    @editable X:int = 1\n';
        const d = find(lintVerse(src), 'QV204')[0];
        expect(applyFix(src, d)).toBe('a := class:\n    @editable\n    X:int = 1\n');
    });

    it('flags if with more than three conditions', () => {
        expect(codes('F():void =\n    if (A?, B?, C?, D?):\n        G()\n')).toEqual(['QV205@2:5']);
        expect(codes('F():void =\n    if (A?, B?, C?):\n        G()\n')).toEqual([]);
    });

    it('flags mixed explicit and implicit returns', () => {
        const bad = 'F(X:int):int =\n    if (X > 0):\n        return 1\n    X\n';
        expect(codes(bad)).toEqual(['QV206@1:1']);
        const good = 'F(X:int):int =\n    if (X > 0):\n        return 1\n    return X\n';
        expect(codes(good)).toEqual([]);
    });
});

describe('configuration and suppression', () => {
    it('respects rule severity overrides', () => {
        const ds = lintVerse('GameManager := class:\n    X:int = 1\n', { rules: { QV101: 'error' } });
        expect(ds[0].severity).toBe('error');
        expect(lintVerse('GameManager := class:\n    X:int = 1\n', { rules: { QV101: 'off' } })).toEqual([]);
    });

    it('supports suppression comments', () => {
        expect(codes('# qv-disable-next-line QV101\nGameManager := class:\n    X:int = 1\n')).toEqual([]);
        expect(codes('GameManager := class: # qv-disable-line\n    X:int = 1\n')).toEqual([]);
        expect(codes('# qv-disable QV102\nF():void =\n    my_x := 1\n    my_y := 2\n')).toEqual([]);
        expect(codes('# qv-disable-next-line QV102\nGameManager := class:\n    X:int = 1\n')).toEqual(['QV101@2:1']);
    });

    it('returns nothing for unparseable input', () => {
        expect(lintVerse('F(:void =\n')).toEqual([]);
    });
});
