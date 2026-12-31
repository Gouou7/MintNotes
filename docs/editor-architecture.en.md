# Editor Architecture

[Back to README](../README.en.md) · [System Design](system-design.en.md) · [Patch Maintenance](../src/editor/patches/README.md) | [简体中文](editor-architecture.md)

The Mint editor builds on the feature model, parsing, serialization, and interaction patterns of upstream Typora-web. This document records adopted editor design constraints and acceptance requirements; changing them requires prior approval. Version changes appear in [Changelog](../CHANGELOG.md).

## Table of Contents

- [Upstream and Generation Pipeline](#upstream-and-generation-pipeline)
- [Document Body and Edit Commits](#document-body-and-edit-commits)
- [Display Modes and Read-Only State](#display-modes-and-read-only-state)
- [Selection, Undo, and IME](#selection-undo-and-ime)
- [Mint Feature Patches](#mint-feature-patches)
- [Workspace, Navigation, and Attachments](#workspace-navigation-and-attachments)
- [Styling Boundary](#styling-boundary)
- [Acceptance](#acceptance)

---

## Upstream and Generation Pipeline

The upstream baseline is pinned to [Typora-web v0.3.1 (commit `317fdb0`)](https://github.com/Yuyz0112/typora-web/tree/317fdb0f89a38cfc98a0bba753deec979c6722e6). Full checksums, patch list, and upgrade instructions live in [patch maintenance](../src/editor/patches/README.md) (Chinese). Core architectural boundaries:

- **Read-only upstream and strict offline generation**: The untouched upstream snapshot (`src/editor/typora-web/`) and feature-grouped patches (`src/editor/patches/`) are verified offline and applied strictly into the gitignored `.generated/typora-web/` directory. Context mismatches, modified baselines, or path escapes fail immediately—fuzzy merging is disallowed.
- **Restricted product entry point**: Product code (`src/editor/product/`) accesses the generated engine exclusively through `src/editor/engine.ts`, never editing the generated tree directly or bypassing the controller to touch ProseMirror internals.
- **Extension priority**: Prefer upstream `FeatureSpec`, MarkdownIt plugins, parse tokens, serializer handlers, and ProseMirror plugins. Patches fill only upstream gaps and necessary product hooks—never re-introduce custom source maps, input rebuilding, or separate read-only renderers.

---

## Document Body and Edit Commits

- **Single source of truth**: Full Markdown (including YAML Front Matter) is the sole persisted, historized, synced, and exported body. Rendered view uses the upstream ProseMirror model and serializer on real edits; source view uses a native `textarea` editing full Markdown directly.
- **Formatting normalization and lossless floor**: Equivalent formatting changes after real edits (emphasis markers, Setext headings, list indentation, table alignment, blank lines, line breaks) are allowed, but text, link targets, unused or duplicate reference definitions, attachment references, and extended syntax **must never be lost**. Code blocks and YAML must not be rewritten by inline rules; incomplete or unknown syntax stays editable.
- **Blockquote input**: Typing `>` does not auto-escape; typing `>` plus space at paragraph start creates a blockquote, preserving characters typed in merged browser input events. Nesting, continuation, exit, and input-rule undo follow upstream behavior. Escaped `\>` stays literal; `>` and backslashes in code stay verbatim.
- **Display never triggers saves**: Initial load, cursor moves, view/read-only toggles, theme changes, local syntax reveals, attachment URL refreshes, and async rendering must never invoke content callbacks or auto-save. Only real edit commits and IME composition finishes trigger callbacks, carrying document identity so delayed results never write into another note.

---

## Display Modes and Read-Only State

The editor exposes two independent toggles—**Show source** and **Read-only**—producing four states:

| Show Source | Read-Only | Body Behavior |
| --- | --- | --- |
| Off | Off | Live editing in rendered view |
| Off | On | Read-only viewing in rendered view |
| On | Off | Direct full-Markdown editing in source view |
| On | On | Viewing, selecting, and copying full Markdown in source view |

- **Rendered view**: Editing and read-only share one engine, parser, feature registry, and typography. Keyboard, input rules, tables, clipboard, and undo follow upstream when editable; read-only rejects any document-mutating transaction.
- **Source view**: Displays full Markdown in a native `textarea` with native selection and undo when editable, re-parsing upon returning to rendered view. Read-only blocks edits while retaining selection and copy.
- **Local source reveals and read-only boundary**: Expanding local syntax (e.g., images or math) inside rendered view affects display only—never toggling the full view mode or read-only switch. Body, Front Matter inspector, and block controls must all obey effective read-only state.
- **Device preferences and forced read-only**: Both toggles persist per device (see [System Design · Note Organization and Local Preferences](system-design.en.md#note-organization-and-local-preferences)).
  - **Protected notes**: Force read-only while allowing source viewing, selection, and copy. Both Protect and Read-only buttons appear active (Read-only disabled) without overwriting the saved preference; unprotecting restores it.
  - **History preview**: Fixed to read-only rendered view with both toggles disabled and device preferences untouched.

---

## Selection, Undo, and IME

- **State and undo boundary**: Toggling read-only inside rendered view keeps the same controller instance. Undo stacks are not promised to share across rendered and source views. Switching notes or external body replacement initializes fresh editor state. Copy/cut/paste follow the active surface's upstream or browser-native behavior.
- **Selection and IME**: Cross-mode selection offsets serve approximate navigation only, never exact source transaction coordinates. IME relies on ProseMirror and browser-native handling: never rebuild input DOM during composition, defer mode/read-only/document switches until composition ends, and merge final commits without duplicate callbacks.

---

## Mint Feature Patches

All editing interactions respect read-only state; editable and read-only rendering share one parser and feature registry.

### Feature Summary

| Feature | Core Behavior and Boundaries |
| --- | --- |
| **Mermaid** | Renders `mermaid` code blocks as safe previews (strict mode, sanitized SVG + revocable Blob URL); keeps source editing accessible on render failure |
| **WikiLink** | Supports `[[Note#Heading\|Alias]]`, paths, and heading jumps; preserves embeds and provides navigation hooks |
| **Footnotes** | Reference definitions, repeated refs, inline footnotes, auto-numbering, and bidirectional jumps; definitions render read-only through the same engine |
| **Comments** | `%%…%%` hides in rendered view while staying in source; ignored inside code regions |
| **Front Matter** | Property inspector supports text, number, boolean, date, and list types; complex or invalid YAML falls back to source view |
| **Code blocks** | Click the header language label to edit the full fence info string (Enter/blur commits); copy button copies body with trailing newline; local highlight.js decorations degrade gracefully on unknown languages or errors |
| **Images** | Clicking a preview while editable expands Markdown source above the image with caret at end; stays expanded while selection touches image syntax and collapses on exit; read-only keeps preview only |

### Math Interaction Details

- **Syntax**: Inline `$…$`, paragraph `$$…$$` compatibility display, and single-/multi-line `$$` block math. Shared delimiter rules ignore code regions and escaped characters; unclosed delimiters remain source text.
- **Editing and navigation**: Clicking or moving selection into inline math reveals source; clicking a math block enters body editing; `$$` + Enter creates a math block, Enter inserts newlines, `Ctrl/⌘ + Enter` or arrow keys at boundaries exit.
- **Render safety**: Uses local KaTeX with trust mode disabled; preview state changes never commit document edits.

### Callout Interaction Details

- **Syntax and attributes**: Supports types, aliases, custom titles, `+`/`-` fold markers, nesting, and color/icon attributes.
- **Creation and navigation**: Marker line + Enter creates and focuses body; Enter inside empty body adds lines; Up/Down traverse **above block → title editor → body → below block**; confirming title moves into body start; empty blocks retain one body line slot, and raw markers stay editable in source view.
- **Controls**: Clicking the icon opens a native menu to switch types (keeping custom titles with the new default look); titles edit inline (Enter/blur commits); folding affects display only.

### Syntax Highlighting and Resource Safety

- **Scope and implementation**: Initial languages cover JS/TS, JSON, HTML/XML, CSS, Python, Shell, YAML, Markdown, and SQL. Calls the [highlight.js string API](https://highlightjs.readthedocs.io/en/latest/api.html#highlight), confirms returned plain text matches source exactly, and extracts only restricted `span` class ranges as decorations—never mutating editable DOM directly.
- **Security and cleanup**: Raw HTML, executable embeds, runtime CDN scripts, and remote fonts are disabled. Unmounting renderers and controls must clean up pending async work, timers, listeners, and temporary resources.

---

## Workspace, Navigation, and Attachments

- **Controllers and layering**: `useNoteEditorIntegration` manages body commits and attachment save identity; `useDocumentNavigation` manages viewport scrolling and outline jumps. The editor never accesses storage, crypto Worker, or sync APIs directly—saves route through the local-first queue.
- **Engine boundary**: Exposes load, mode/read-only switch, change callback, focus, approximate source offset, heading jump, refresh, insertion bookmark, IME state, and destroy. ProseMirror types and view access remain confined to engine, patches, and engine tests; product components never dispatch ProseMirror transactions directly. Outlines extract top-level headings from the same upstream MarkdownIt instance.
- **Safe attachment insertion**: Attachments persist encrypted before inserting `webmd-attachment:` references. Paste, drop, and toolbar uploads bind document identity and a live position bookmark tracking edits on the same surface; switching notes, locking, destroying, changing modes, entering read-only, or invalidating the bookmark cancels insertion with a retry prompt rather than inserting into the wrong note.
- **Image URL lifecycle**: Attachment Blob URLs come from the product resolver, managed and revoked on lock by the workspace controller, never written to Markdown. External images load HTTPS only with `no-referrer`, retry on reconnect/foreground, and never probe code or YAML links.

---

## Styling Boundary

- Upstream `widgets.css` and `theme-typora.css` remain untouched as the base typography layer.
- `src/editor/product/typora-overrides.css` is Mint's single stylesheet override entry for theme colors, font sizes, code wrapping, container scrolling, mobile layout, and styling of code blocks, images, math, Callouts, footnotes, and Front Matter inspectors.
- Icons render through `AppIcon` with explicit `lucide-react` imports; new copy covers English, Simplified Chinese, and Traditional Chinese with translatable accessible labels on icon-only buttons.

---

## Acceptance

- **Upstream and patched tests**: Unmodified and patched upstream test suites run separately, keeping original `tests/` and `specs/` intact. Patched test expectations are permitted only for intentional Mint behavioral changes with documented rationale—never silently skip tests.
- **Mint regression coverage**: Verify both Markdown serialization and real browser interaction covering:
  - All four Show source × Read-only combinations, protected-note and history-preview boundaries, zero saves on load or toggles;
  - Nested syntax, incomplete input, literal syntax in code, IME composition commits, delayed attachment insertion and cancellation, teardown cleanup, Front Matter properties, tables, images, code highlighting, and copy;
  - Preparation script tests covering clean trees, tampered baselines, bad context, and path traversal.
- **Cross-browser and hardware verification**: Single-worker browser runs cover Chromium, Firefox, WebKit across desktop/tablet/mobile viewports, light/dark themes, font sizes, code wrap, and workspace scroll containers; close launched browsers and temp servers afterward. Simulated events cannot replace real iPhone/iPad IME, soft keyboard, safe area, PWA, and touch clipboard testing—always report passed checks and remaining manual hardware verification explicitly.
