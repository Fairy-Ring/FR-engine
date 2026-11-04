# RuneScript language server

A stdio LSP server for Fairy Ring's RuneScript content. It does not start the
engine, pack content, or write source files. Rename returns a standard
`WorkspaceEdit`; the client decides whether to apply it.

## Install and run

Use Node.js 24 or later. Install this package separately from the engine:

```sh
cd engine/tools/rs2-lsp
npm ci
npm start
```

Run `npm ci` in the engine owning the launcher first. Its repository-relative
vendored compiler installs the Fairy Ring `0.9.7-fr.1` fork. Per-file ranges
and cached parsing are enabled by default. Install this LSP package separately
as above. The default layout is a worktree pair:

```text
<root>/content/scripts/engine.rs2
<root>/engine/tools/rs2-lsp/launcher.mjs
```

For each opened file, the server finds the content root from
`scripts/engine.rs2`, then selects that root's sibling `engine/` directory.
Only a root without a sibling engine uses the launcher-owned engine as its
fallback. A missing `tools/rs2check.ts` does not change that selection.
The server logs the selected engine path for every root.

The checker code and compiler always come from the launcher engine. A separate
worker for each root loads the selected engine's source tables and TypeScript
aliases. Command signatures come from that content root's `scripts/engine.rs2`.
Older engines therefore do not need their own checker or compiler fork.
If their source APIs are incompatible, support for that root stops with one
warning diagnostic on `scripts/engine.rs2` and one log warning. Document pulls
also return the warning. The server does not substitute another engine's tables.

`RS2_ENGINE_DIR` overrides source-engine selection. A relative override resolves
from the content root. An absent override directory is an error. An incompatible
directory produces the same root warning, never a fallback.

## Features

- Parse, type, code-generation and pointer diagnostics through the compiler.
  Open document buffers are checked without saving them. Closing a document
  releases its overlay. Changes are coalesced for 250 ms; an obsolete check never
  replaces diagnostics for a newer buffer. Both push and document-pull
  diagnostics are supported.
- Definitions and references for `~procs`, `@labels`, `[trigger,name]` headers,
  `^constants`, `%varps`/`%varbits`, engine commands and config symbols.
  Typed call parameters distinguish namespaces such as an obj and npc with the
  same name. Source declarations take precedence over pack-table fallbacks.
- Hover shows the declaration line. Engine-command hover also shows the
  compiler's required, set and invalidated pointers, including primary or
  secondary protected-player access. Config hover includes its properties.
- Document and workspace symbols.
- Prepare-rename and rename for procs, labels and constants only. Ambiguous
  declarations, invalid identifiers and same-namespace collisions are rejected.
  Prefixes, strings and comments are not renamed. Embedded RuneScript string
  interpolation is indexed.
- Per-file declaration updates, lazy reference indexing, open buffers,
  watched-file notifications, and multiple content roots.

Config navigation covers `.constant`, `.obj`, `.npc`, `.loc`, `.inv`, `.varp`,
`.varbit`, `.varn`, `.vars`, `.param`, `.enum`, `.struct`, `.seq`, `.spotanim`,
`.idk`, `.hunt`, `.mesanim`, `.dbtable`, `.dbrow`, `.if` and `.pack` files. It ports
every static and regex entry from upstream `resource/configKeys.ts`: multi-target
and hunt/check keys, positional `walkanim`, shop `stockN`, obj `countN`, sequence
`frameN`/`replaceheld*`, message `lenN`, interface layers, models and animations.
`param` values use the parameter's declared type. Database `data` values use
the row's table and the column's tuple types; columns are navigable declarations.
Enum values/defaults, `autoint` inputs, parameter defaults and interface script
operations follow upstream's typed matching. Model/frame references use
`model.pack`/`anim.pack` fallbacks; this server does not open binary assets.
There are no omitted entries from that upstream key registry. This is not a
second config compiler: plain text properties, primitive values and comments
are not symbol references. A missing or ambiguous type declaration does not
invent a reference. Untyped RuneScript names resolve only in a unique namespace.

## Compiler boundary

`compiler.ts` is the only coupling to `rs2check` and the compiler fork. It exposes
`createCompilerSession()`, whose session implements `check(changed?)` and
`dispose()`. Diagnostics use 1-based Unicode code-point columns and an exclusive
end. `diagnostics.ts` converts them to 0-based UTF-16 LSP ranges; the server
explicitly advertises UTF-16.

The launcher engine's installed compiler exports `createCheckSession`. The
adapter uses that compiler for every root, including worktrees whose engines
still install upstream 0.9.7. Those worktrees supply engine sources, not compiler
code. The legacy `rs2check.checkContent` path is available only for the launcher's
own engine when its compiler lacks the session API. It is whole-program,
reports end = start and approximates stages. Other source engines require the
session API. Compiler failures never produce an invented clean result.

To select another local fork explicitly, set `RS2_LSP_COMPILER` to its built
module path or `file:` URL. Relative paths resolve from the content root.
An explicit override without `createCheckSession` is rejected, not silently
replaced by the legacy checker. The adapter refreshes compiler symbol tables for
config changes; the fork owns correct parse-cache invalidation. Semantic and
pointer checking remain whole-program when required by the compiler.

The compiler worker starts before indexing each root. It returns lightweight
engine metadata before initializing the compiler. Navigation waits only for the
source index, not compiler readiness. Project-loading progress ends when the
index is ready. Background checks do not hold the client's project-loading gate.
Reference relinking scans declarations in source order rather than searching
every declaration for every source line, including large config and pack files.
Source overlays exist only within the worker. Filesystem functions are restored
even if compilation throws. Compiler console output goes to stderr. Stdout is
reserved for LSP frames.

## Memory and project lifetime

The server keeps at most one content project resident, including its compiler
worker. Each request holds a lease until its operation finishes.
When another root needs a slot, the server evicts the least-recently-used idle
project and waits for its worker to stop before loading the replacement.
Requests wait if every resident project is busy. No request uses an index
that eviction can dispose underneath it.
The single-project budget bounds the real compiler's memory as well as the
index. Switching roots rebuilds that root instead of retaining another full
compiler session; registered roots are not forgotten.

An evicted root remains registered. A later request rebuilds its index and
worker from current disk contents and every still-open document buffer.
Unsaved diagnostics and navigation therefore survive eviction. Workspace
symbol queries visit all registered roots without retaining them all at once.
File-watch and document-close notifications do not reload an evicted root.
Background diagnostics run only while a project is resident.

Index storage does not retain full tokenizer objects per source word.
The parser streams each file, and reference bodies are indexed on demand.
Persistent reference locations use compact numeric storage rather than copied
URI/range objects. Pack files supply declarations, not reference bodies.
Source changes invalidate dependent lazy references. No larger V8 heap is
required or configured.

## omp configuration

The content repository owns these files so each content worktree gets them:

`content/.omp/lsp.json`:

```json
{
  "servers": {
    "runescript": {
      "command": "node",
      "args": ["../engine/tools/rs2-lsp/launcher.mjs", "--stdio"],
      "fileTypes": [".rs2", ".constant", ".obj", ".npc", ".loc", ".inv", ".varp", ".varbit", ".varn", ".vars", ".param", ".enum", ".struct", ".seq", ".spotanim", ".idk", ".hunt", ".mesanim", ".dbtable", ".dbrow", ".if", ".pack"],
      "rootMarkers": ["scripts/engine.rs2"],
      "languageId": "runescript"
    }
  }
}
```

```yaml
# content/.omp/config.yml
lsp:
  enabled: true
task:
  enableLsp: true
```

Start omp with the **content root as its cwd**. Project LSP configuration is
loaded from that cwd, and the relative launcher path assumes that root.
`task.enableLsp` is the separate subagent gate; `lsp.enabled` alone is not enough.
An agent that declares an explicit `tools` list must include `lsp`. An agent
without a tool allowlist receives the standard enabled tools. A parent's
restricted `--tools` selection and read-only policy can further restrict a
subagent. Do not use `diagnostics` with `file: "*"`: omp reserves that form for
its built-in workspace checkers. Use a concrete RuneScript/config file or glob.
For rename previews, pass `apply: false`; omp otherwise applies the edit.

### Agents with an orchestrator cwd

omp reads project configuration from its session cwd, not from the file being
opened or an ancestor of that file. The content-owned configuration above does
not configure an agent whose cwd is a separate orchestrator directory. Install
`.omp/lsp.json` and `.omp/config.yml` in that directory too. Use an absolute
launcher path there, for example `/path/to/FR-vault/vendor/engine/tools/rs2-lsp/launcher.mjs`,
with the same file types, language ID and subagent settings shown above.
Set `rootMarkers` to `[".omp/lsp.json"]`: this is a cwd-only activation gate,
not a rule for selecting the content root or its engine.

The initial LSP workspace is the session cwd. Before opening a file outside
that checkout, omp adds the file's actual Git checkout as a workspace folder.
This server advertises workspace-folder changes and keeps a separate project
for each content root. One configured server can therefore serve files from
multiple worktree pairs while its process remains in the orchestrator cwd.
The absolute launcher locates server code; it does not pin every file to the
vendor engine. Engine selection still follows each file's content root, with
the launcher-owned engine used only when the sibling engine is absent.

## Tests and maintenance

```sh
npm test
npm run typecheck
npm run lint
npm run format:check
```

Tests use `node --test`, an in-memory index fixture, the real read-only sibling
content corpus, compiler-worker checks with unsaved buffers, and a framed stdio
client. The paired content must have a clean `rs2check` baseline. No engine or
browser is started. `lint` and `format:check` use the engine's existing tools.
The LSP's dependencies remain separate from the engine's compiler dependency.

The six-root regression copies the real source corpus into private fixtures.
It measures the main heap after GC and the OS process RSS high-water mark
through a test-only Node IPC preload; worker memory is included in RSS.
The bounds are a 512 MiB retained main-heap increase, 3 GiB peak process RSS
(including the full compiler worker), and at most one compiler worker.
It also tests parallel navigation, worker teardown, workspace symbols, and
unsaved-buffer restoration after eviction. The preload does not add a server
RPC or change heap-size flags.

The tokenizer, trie and matching/indexing logic are ported from
[LostCityRS/RuneScriptLanguage](https://github.com/LostCityRS/RuneScriptLanguage)
at `d965f1e725be09aab23d7a12b0fb09f86149483a`, without the VS Code API.
See [LICENSE.RuneScriptLanguage](LICENSE.RuneScriptLanguage) for the retained MIT
copyright and license. Protocol transport uses `vscode-languageserver` and
`vscode-languageserver-textdocument` directly.
