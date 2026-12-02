# QOOBIT Verse Formatter

A formatter and naming-convention checker for [Verse](https://dev.epicgames.com/documentation/fortnite/verse-language-reference) (`.verse`) files, based on Epic's [Verse Code Style Guide](https://dev.epicgames.com/documentation/fortnite/verse-code-style-guide-in-unreal-editor-for-fortnite).

It works alongside Epic's official Verse extension: Epic's extension provides syntax highlighting, compilation and IntelliSense; this extension formats code and reports style issues.

## Features

### Formatting (Format Document / Format Selection / format on save)

| Style guide rule | Before | After |
|---|---|---|
| Four spaces per level, never tabs | `⇥X:int = 1` / 2-space blocks | `    X:int = 1` |
| Identifier and type together | `Score : int` | `Score:int` |
| Spaces around `=` and `:=` | `Score:int=0`, `X:=5` | `Score:int = 0`, `X := 5` |
| Spaces around operators | `4+(2*(A+B))` | `4 + (2 * (A + B))` |
| One space after commas, none inside brackets | `F( A,B )` | `F(A, B)` |
| Specifiers stay attached | `OnBegin<override>()<suspends>: void=` | `OnBegin<override>()<suspends>:void =` |
| `if (` / `for (` | `if(X > 0):` | `if (X > 0):` |
| Attributes on their own line | `@editable Button:button_device = …` | `@editable` ⏎ `Button:button_device = …` |
| No `()` on non-inheriting classes | `my_class := class():` | `my_class := class:` |
| `using` sorted alphabetically | | `using { /Fortnite.com/… }` before `using { /Verse.org/… }` |
| Functions separated by a blank line *(QOOBIT preference)* | stacked `A():void =` / `B():void =` | one blank line between them |
| Variables with attributes separated by a blank line *(QOOBIT preference)* | stacked `@editable` fields | one blank line around each `@editable` field; plain `var`s still stack |

The formatter also trims trailing whitespace, collapses runs of blank lines, keeps your line endings (CRLF/LF), and adds a final newline.

**Safety.** Verse indentation is meaningful, so the formatter is deliberately conservative:

- It never moves a line to a different block. It only normalizes how wide each indentation level is.
- If a file can't be fully tokenized (for example an unterminated string or unbalanced brackets), it makes **no changes** and shows a warning.
- After formatting, it checks that every token is unchanged and that formatting again gives the same result. If either check fails, nothing is applied.
- String contents, comments and member-access/dot-space forms (`spawn. F()`) are never rewritten.

### Missing and unused imports

When you format a whole document, the formatter adds the `using { /Path }` statements the file is missing. For example, a file that uses `vector3` and `transform` without importing their module gets `using { /Verse.org/SpatialMath }`. If the file has a commented-out `# using { /Verse.org/SpatialMath }`, that line is uncommented instead, and `sortUsings` puts it in order.

- **The file doesn't need to compile.** Imports are found from tokens, so a file with an unfinished `if` still gets its imports, as long as it tokenizes (no unclosed brackets or strings).
- **Where the API data comes from**, first match wins:
  1. For a file in a UEFN project: that project's own digests, found through `%LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/<Project>/vproject/<Project>.vproject` (written when UEFN opens the project). These match the project's Fortnite build exactly.
  2. Digests you list in `qoobitVerse.imports.digestPaths`.
  3. Digests in the open workspace folders. UEFN's generated workspace includes its "Built-in Digests" folder, or your repository can keep its own copy.
  4. The newest built-in digests any UEFN project on this machine has.

  The extension doesn't ship any Epic digests. Without UEFN on the machine, point `qoobitVerse.imports.digestPaths` at a copy.
- **No guessing.** If several modules define a name (`vector3` is in both `/Verse.org/SpatialMath` and `/UnrealEngine.com/Temporary/SpatialMath`), the field names in `vector3{Left := …}` pick the right one. A module the file already imports also settles it. If the name is still ambiguous, nothing is added: the name is reported (QV302) with a quick fix for each module.
- **Extension methods count too.** `NewEntity.SetGlobalTransform(...)` needs `/Verse.org/SceneGraph`, because `SetGlobalTransform` extends `entity` there. It is detected when the file states the value's type (`NewEntity := Wall1{}`, `Target:entity`) and that type is, or inherits from, the extended type. If the type is unknown, or has its own method of that name, nothing is added.
- **Unused imports are faded, not removed.** A `using` that provides nothing the file uses is shown faded (QV303), with an optional quick fix to remove it.
- **Also available on its own** as **QOOBIT Verse: Add Missing Imports**, from the Source Action menu, or on save:

  ```jsonc
  "[verse]": { "editor.codeActionsOnSave": { "source.addMissingImports": "explicit" } }
  ```

To turn it off during formatting, set `qoobitVerse.format.addMissingImports` to `false`. Range formatting (Format Selection) never adds imports.

**Using your own digests.** If no digests are found, imports are left alone and a warning is shown once. Point `qoobitVerse.imports.digestPaths` at `*.digest.verse` files, a folder that contains them, or a UEFN VerseProject folder:

```jsonc
"qoobitVerse.imports.digestPaths": ["%LOCALAPPDATA%/UnrealEditorFortnite/Saved/VerseProject/MyProject"]
```

### Naming and style diagnostics

| Rule | Default | Description |
|---|---|---|
| QV101 | warning | Type names (classes, structs, enums, interfaces, parametric types, type parameters) use `lower_snake_case`. |
| QV102 | warning | Everything else uses `PascalCase`: modules, functions, variables, constants, fields, parameters and enum values. |
| QV103 | warning | Don't decorate type names: no `_type`/`_class` suffix, and no `_t` on type parameters. |
| QV104 | warning | `<suspends>` functions shouldn't end in `Async`. |
| QV105 | info | Event fields end with `Event`; handlers passed to `.Subscribe(...)` start with `On`. |
| QV106 | off | Interface names are adjectives (`printable`) or end with `_interface`. |
| QV107 | warning | Enum values don't repeat the enum name as a prefix (`COLOR_Red`). |
| QV201 | info | Indentation isn't 4 spaces per level (or uses tabs). |
| QV202 | warning | Dot-space form (`spawn. F()`). Use braces: `spawn { F() }`. |
| QV203 | info | `class():` on a class that doesn't inherit. |
| QV204 | info | Attribute on the same line as the declaration. |
| QV205 | info | More than three conditions in a single-line `if (...)`. |
| QV206 | info | A function that mixes `return` with an implicit final result. |
| QV301 | info | A name comes from a module that isn't imported. Quick fix adds the `using`. *(needs digests)* |
| QV302 | info | A name comes from several modules that aren't imported. One quick fix per module. *(needs digests)* |
| QV303 | hint | Nothing from an imported module is used. Shown faded. *(needs digests)* |

Only names **declared in the current file** are checked. Calls to Epic APIs and `<override>` methods are never flagged.

**Quick fixes** (Ctrl+.) include "Rename to `SuggestedName` in this file", structural fixes for QV202–QV204, and "Disable QVxxx for this line".

> The rename quick fix only updates occurrences in the current file. If a name is used from other files, rename it with **Rename Symbol (F2)** where your Verse language server supports it, or update the other files yourself.

**Suppressing diagnostics**

```verse
# qv-disable QV105                    # whole file
# qv-disable-next-line QV102          # next line only (omit codes for all rules)
legacy_name:int = 0 # qv-disable-line
```

## Making it the default formatter

VS Code uses one default formatter per language. If Epic's extension is installed, run **QOOBIT Verse: Set as Default Verse Formatter** from the Command Palette, or accept the prompt shown on first use. This adds the following to your user settings:

```jsonc
"[verse]": {
    "editor.defaultFormatter": "qoobit.verse-formatter",
    "editor.formatOnSave": true // optional
}
```

## Settings

| Setting | Default | Description |
|---|---|---|
| `qoobitVerse.format.enable` | `true` | Enable formatting. |
| `qoobitVerse.format.indentSize` | `4` | Spaces per indentation level. |
| `qoobitVerse.format.tabSize` | `4` | Width used to read existing tabs. |
| `qoobitVerse.format.typeAnnotationSpacing` | `compact` | `compact` → `X:int` (style guide); `spaced` → `X : int`. Anonymous parameters stay `(:float)` either way. |
| `qoobitVerse.format.operatorSpacing` | `true` | Spaces around binary operators. |
| `qoobitVerse.format.maxBlankLines` | `2` | Maximum consecutive blank lines. |
| `qoobitVerse.format.blankLinesBetweenFunctions` | `1` | Minimum blank lines around each function definition in a block. Doc comments and attributes above a function stay attached to it. `0` keeps your existing spacing. |
| `qoobitVerse.format.blankLinesBetweenAttributedVariables` | `1` | Minimum blank lines around each variable that has attributes (`@editable`, `@editable_number(...)`, …). Its attributes and doc comments stay attached; plain variables can still be stacked. `0` keeps your existing spacing. |
| `qoobitVerse.format.sortUsings` | `true` | Sort contiguous `using { … }` blocks. |
| `qoobitVerse.format.addMissingImports` | `true` | Add missing `using { … }` statements when formatting a whole document (needs digests). |
| `qoobitVerse.format.splitAttributes` | `true` | Move attributes onto their own line. |
| `qoobitVerse.format.removeEmptyClassParens` | `true` | `class():` → `class:`. |
| `qoobitVerse.format.trimTrailingWhitespace` | `true` | Trim trailing whitespace. |
| `qoobitVerse.format.finalNewline` | `true` | End files with a newline. |
| `qoobitVerse.lint.enable` | `true` | Enable diagnostics. |
| `qoobitVerse.lint.ignoreDigestFiles` | `true` | Skip generated `*.digest.verse` files. |
| `qoobitVerse.lint.rules` | `{}` | Per-rule severity, e.g. `{ "QV105": "off", "QV102": "error" }`. |
| `qoobitVerse.imports.digestPaths` | `[]` | Your own digest files, digest folders or UEFN VerseProject folders, for files outside a UEFN project. |
| `qoobitVerse.promptDefaultFormatter` | `true` | Offer to become the default Verse formatter. |

## Command line

The bundled CLI uses the same formatter and linter, which is handy for CI or pre-commit hooks:

```sh
node dist/cli.js --check Content/**/*.verse    # exit 1 if anything needs formatting
node dist/cli.js --write Content/**/*.verse    # format in place
node dist/cli.js --lint  Content/**/*.verse    # print diagnostics
node dist/cli.js file.verse                    # print formatted output
node dist/cli.js --write --add-imports Content/**/*.verse   # also add missing imports
node dist/cli.js --lint --digests=<folder> file.verse       # your own digests, outside a UEFN project
```

## Development

```sh
npm install
npm run build        # bundle dist/client.js, dist/server.js, dist/cli.js
npm test             # unit, fixture, corpus and language-server tests
npm run typecheck
npm run package      # produce verse-formatter-<version>.vsix
```

Press **F5** in VS Code and choose **Run Extension** to open an Extension Development Host on `test/fixtures/sample`. That sample workspace already selects this formatter. Use **Extension + Language Server** to debug the server too, on port 6011.

### Layout

```
src/core/        Formatter and linter, with no VS Code dependency
  lexer.ts         Verse tokenizer (specifiers, paths, interpolated strings, nested comments)
  lines.ts         Logical lines and indentation-depth model
  formatter.ts     Formatting pipeline and safety checks
  rules/           Spacing rules and structural rewrites
  linter/          Naming/style rules, case helpers, suppressions
src/server/      Language server: formatting, diagnostics, code actions
src/client/      VS Code extension: starts the server, commands
src/cli.ts       Command-line entry point
test/            vitest suites and fixtures
```

`test/corpus.test.ts` formats every Verse digest found under `%LOCALAPPDATA%\UnrealEditorFortnite\Saved\VerseProject\*\Digests`, plus anything listed in the `VERSE_CORPUS` environment variable (separated by `;`). It checks that each file formats safely and idempotently.

## License

MIT © QOOBIT
