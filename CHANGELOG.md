# Changelog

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
