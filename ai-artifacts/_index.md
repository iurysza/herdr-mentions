---
description: Start here to understand Herdr Mentions's domain language, 6-agent session resolution and GPUI runtime boundaries.
---

# Herdr Mentions knowledge base

Herdr Mentions extracts files, images and URLs from the focused coding agent's transcript and renders them in a Herdr App panel or overlay. Start with the [domain language](./CONTEXT.md) when terms such as *Turn*, *Kind priority*, *Root* or *Soft path* need exact definitions.

Use the [runtime architecture](./architecture.md) to trace how `mod/mentions/main.js` detects the focused agent, resolves its session across 6 harnesses, parses mentions in `mod/mentions/model.js` and coordinates keyboard focus with Herdr Inbox through `mod/mentions/panel-focus.js`.

## Suggested routes

If you are adding support for a new coding agent or fixing session matching, read [Session resolution](./architecture.md#session-resolution) and run `node mod/mentions/check-mentions.cjs` alongside `mod/mentions/check-sessions.cjs`.

If you are changing file grouping, link caption parsing or kind priority, start with [CONTEXT.md](./CONTEXT.md#language), then trace [Transcript parsing and tree building](./architecture.md#transcript-parsing-and-tree-building).

If you are modifying how Mentions opens files or hands focus to Herdr Files, check [Herdr Inbox integration](./architecture.md#herdr-inbox-integration) and `mod/mentions/check-actions.cjs`.
