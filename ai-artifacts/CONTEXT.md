---
description: Defines the canonical domain language for Herdr Mentions's transcript extraction, priority ranking and view models.
---

# Herdr Mentions context

Herdr Mentions reads transcripts from 6 different coding agent formats and normalizes them into one shared mention model. These terms carry one consistent meaning across [architecture.md](./architecture.md), `mod/mentions/model.js` and the test suites.

## Model

```mermaid
flowchart LR
  Terminal["Focused terminal"] -->|"resolves"| Session["Agent session"]
  Session -->|"splits into"| Turn["Turn"]
  Turn -->|"extracts"| Mention["Mention (M, R, $, text)"]
  Mention -->|"groups into"| Root["Root (worktree, live, scratch, links)"]
```

## Language

**Artifact**:
A file, bundle or link saved to a project, recorded in `~/.projects/<slug>/artifacts/index.json` by `nexus artifact`. It outlives the session it came from.
_Avoid_: mention, bookmark

**Press**:
The reports the Press writes: a project's daily report, and the two **editions** about every project, **Front Page** (a day) and **Weekly** (an ISO week). Its **covered day** is the day it is about, not the morning it was written.
_Avoid_: journal, news

**Scope**:
Which of the panel's two lists shows: **Project** (artifacts) or **Session** (mentions).
_Avoid_: view, tab

**Turn**:
One user prompt and the assistant messages and tool calls that follow it. Each turn gets a trimmed label (up to 48 characters) from the user's message. Assistant output before any user prompt goes into a fallback turn.
_Avoid_: message group, exchange

**Mention**:
A normalized file path, image path or URL extracted from a turn, carrying its target, optional line number, optional Markdown caption, kind and occurrence count.
_Avoid_: reference, citation, artifact

**Kind priority**:
The precedence order used when the same target appears multiple times inside a turn or across the session: written (`M`) beats read (`R`), which beats command (`$`), which beats prose text (`"`).
_Avoid_: weight, rank

**Soft path**:
A file path scanned by regular expression from shell command output or assistant prose, rather than from a structured file-tool call. Soft paths must exist on disk to survive filtering. Tool-call paths always stay.
_Avoid_: heuristic path, guessed path

**Root**:
A top-level bucket in **Files** view that classifies a mention by location: active worktree (`wt`), `~/.config/herdr-app` live setup (`live`), home or `/tmp` scratch (`scratch`), another directory (`folder`) or web URL (`links`).
_Avoid_: category, workspace

**Caption**:
The human-readable text label from a Markdown link (`[Caption](target)`), preserved alongside the target URL or path without being capped at the 48-character turn-label limit.
_Avoid_: title, alias
