import { Severity } from '../options';

export interface RuleInfo {
    id: string;
    defaultSeverity: Severity;
    description: string;
}

export const RULES: Record<string, RuleInfo> = {
    QV101: { id: 'QV101', defaultSeverity: 'warning', description: 'Type names (classes, structs, enums, interfaces, type aliases, type parameters) use lower_snake_case.' },
    QV102: { id: 'QV102', defaultSeverity: 'warning', description: 'Everything else (modules, functions, variables, constants, fields, parameters, enum values) uses PascalCase.' },
    QV103: { id: 'QV103', defaultSeverity: 'warning', description: 'Do not decorate type names: no _type/_class suffix, and no _t suffix on type parameters.' },
    QV104: { id: 'QV104', defaultSeverity: 'warning', description: '<suspends> functions should not be named with an Async suffix.' },
    QV105: { id: 'QV105', defaultSeverity: 'info', description: 'Events end with "Event"; handlers passed to Subscribe start with "On".' },
    QV106: { id: 'QV106', defaultSeverity: 'off', description: 'Interface names should be adjectives (e.g. printable) or end with _interface.' },
    QV107: { id: 'QV107', defaultSeverity: 'warning', description: 'Enum values should not repeat the enum name as a prefix (COLOR_Red).' },
    QV201: { id: 'QV201', defaultSeverity: 'info', description: 'Indent with 4 spaces per level; never tabs.' },
    QV202: { id: 'QV202', defaultSeverity: 'warning', description: 'Use braces instead of the dot-space form (spawn. F() → spawn { F() }).' },
    QV203: { id: 'QV203', defaultSeverity: 'info', description: 'Do not use () on non-inheriting class definitions.' },
    QV204: { id: 'QV204', defaultSeverity: 'info', description: 'Put each attribute on its own line.' },
    QV205: { id: 'QV205', defaultSeverity: 'info', description: 'Avoid more than three conditions in a single-line if (...); use the multi-line if:/then: form.' },
    QV206: { id: 'QV206', defaultSeverity: 'info', description: 'If a function uses an explicit return anywhere, all of its returns should be explicit.' },
};
