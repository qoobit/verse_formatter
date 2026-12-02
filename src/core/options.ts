export interface FormatOptions {
    indentSize: number;
    tabSize: number;
    typeAnnotationSpacing: 'compact' | 'spaced';
    operatorSpacing: boolean;
    maxBlankLines: number;
    /** Minimum blank lines around function definitions within a block (0 = keep existing spacing). */
    blankLinesBetweenFunctions: number;
    /** Minimum blank lines around variables that have attributes such as @editable (0 = keep existing spacing). */
    blankLinesBetweenAttributedVariables: number;
    sortUsings: boolean;
    /** Add `using { /Path }` statements for names found in the UEFN digests (needs an import context). */
    addMissingImports: boolean;
    splitAttributes: boolean;
    removeEmptyClassParens: boolean;
    trimTrailingWhitespace: boolean;
    finalNewline: boolean;
}

export const DEFAULT_FORMAT_OPTIONS: FormatOptions = {
    indentSize: 4,
    tabSize: 4,
    typeAnnotationSpacing: 'compact',
    operatorSpacing: true,
    maxBlankLines: 2,
    blankLinesBetweenFunctions: 1,
    blankLinesBetweenAttributedVariables: 1,
    sortUsings: true,
    addMissingImports: true,
    splitAttributes: true,
    removeEmptyClassParens: true,
    trimTrailingWhitespace: true,
    finalNewline: true,
};

export type Severity = 'off' | 'hint' | 'info' | 'warning' | 'error';

export interface LintOptions {
    indentSize: number;
    rules: Record<string, Severity>;
}

export function resolveFormatOptions(partial?: Partial<FormatOptions>): FormatOptions {
    const o = { ...DEFAULT_FORMAT_OPTIONS };
    if (!partial) return o;
    for (const key of Object.keys(o) as Array<keyof FormatOptions>) {
        const v = partial[key];
        if (v !== undefined && v !== null && typeof v === typeof o[key]) {
            (o as Record<string, unknown>)[key] = v;
        }
    }
    o.indentSize = clampInt(o.indentSize, 1, 8, 4);
    o.tabSize = clampInt(o.tabSize, 1, 8, 4);
    o.maxBlankLines = clampInt(o.maxBlankLines, 0, 100, 2);
    o.blankLinesBetweenFunctions = clampInt(o.blankLinesBetweenFunctions, 0, 10, 1);
    o.blankLinesBetweenAttributedVariables = clampInt(o.blankLinesBetweenAttributedVariables, 0, 10, 1);
    if (o.typeAnnotationSpacing !== 'compact' && o.typeAnnotationSpacing !== 'spaced') o.typeAnnotationSpacing = 'compact';
    return o;
}

function clampInt(v: number, min: number, max: number, fallback: number): number {
    if (!Number.isFinite(v)) return fallback;
    return Math.min(max, Math.max(min, Math.round(v)));
}
