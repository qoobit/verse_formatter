# Changelog

## 0.2.0

Missing and unused imports.

- Formatting a whole document adds missing `using { /Path }` statements, or uncomments a matching
  `# using { ... }` line; `sortUsings` then puts them in order. Modules are found from tokens, so the
  file doesn't need to compile. Names defined in several modules are matched by archetype field names
  or by modules already imported, and are never guessed. Extension methods called with a dot
  (`NewEntity.SetGlobalTransform(...)`) count too when the file states the value's type
  (`NewEntity := Wall1{}`, `X:entity`) and that type inherits the extended one.
  Format Selection never adds imports.
- `qoobitVerse.format.addMissingImports` setting (default `true`) to turn this off during formatting.
- **QOOBIT Verse: Add Missing Imports** command and `source.addMissingImports` code action
  (usable in `editor.codeActionsOnSave`).
- Import diagnostics: QV301 (missing import, with a quick fix), QV302 (ambiguous name, with a quick
  fix per module) and QV303 (unused import, shown faded with an optional quick fix to remove it).
- API data comes from UEFN's digests, first match wins: the file's UEFN project (through its
  `.vproject`), then `qoobitVerse.imports.digestPaths` (your own digest files or folders), then
  digests in the open workspace folders, then the newest built-in digests any UEFN project on this
  machine has. The extension ships no Epic digests. If none are found, a warning is shown once.
- CLI: `--add-imports` and `--digests=<path>`. The current folder is searched like a workspace folder.
- Fix: the language server no longer exits when a client rejects a warning popup, including the
  "could not format" warning from 0.1.0.

## 0.1.0

Initial release.

- Document and range formatting for `.verse` files following Epic's Verse Code Style Guide:
  4-space indentation, operator/assignment/comma spacing, `Name:type` annotations,
  attached specifiers, `using { ... }` sorting, attributes on their own line, `class():` → `class:`.
- `qoobitVerse.format.typeAnnotationSpacing` setting: `compact` (`Name:type`, the style guide default)
  or `spaced` (`Name : type`). Block colons, path qualifiers and anonymous parameters (`(:float)`)
  are left as they are in both modes.
- `qoobitVerse.format.blankLinesBetweenFunctions` setting (default `1`): separates each function
  definition from neighbouring statements with a blank line, keeping doc comments and attributes attached.
- `qoobitVerse.format.blankLinesBetweenAttributedVariables` setting (default `1`): separates variables
  that have attributes such as `@editable` from their neighbours; plain variables still stack.
- Safety net: the formatter refuses to change files it cannot fully tokenize, and verifies
  that every token is preserved and the output is stable.
- Language server with naming-convention diagnostics (QV101–QV107), style diagnostics
  (QV201–QV206), quick fixes, and `# qv-disable` suppression comments.
- `QOOBIT Verse: Set as Default Verse Formatter` command.
- Command-line formatter/linter (`dist/cli.js`).
