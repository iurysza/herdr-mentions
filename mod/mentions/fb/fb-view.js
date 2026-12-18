// Shared GPUI file browser view (Mentions + Project): filter box, collapsible tree,
// bottom action bar (Preview ↵, Annotate a, Neovim e, Default app o, Copy path y, plus consumer extras),
// and split/expanded preview pane.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { checking, settings, readTextFile, home, appHome, exec } from "herdr";
import { alpha } from "./color.js";
import { scrollList } from "./list.js";
import {
  buildRows,
  findNodeById,
  initialState,
  keyIntent,
  reduce,
  previewKind,
  isTextKind,
  htmlTitle,
  humanBytes,
  shortPath,
  codeFenceLang,
  extOf,
  previewSequence,
} from "./fb-model.js";
import { DEFAULT_ACTIONS, defaultCanAct, runDefaultAction, openInBrowser } from "./fb-actions.js";

const ROW_H = 26;
const INDENT = 16;
const PAD_X = 10;
// At this width or wider an open preview sits beside the list instead of under it.
const SIDE_SPLIT_WIDTH = 680;
// image() loads only paths under appHome(), so a previewed image is linked (or copied) in here first.
const IMAGE_CACHE = "cache/fb-preview";
let cacheRun = 0;

const zoom = () => Number(settings()?.zoom) || 1;

const monoFont = () => /** @type {string} */ (settings()?.font_family ?? "JetBrains Mono");
const mono = (el) => el.font_family(monoFont());

const keycap = (s, t) => div().min_w(18).h(18).px(4).flex().flex_none().items_center().justify_center().rounded(4)
  .bg(alpha(t.foreground, "12")).text_size(10).font_medium().text_color(alpha(t.foreground, "bf")).child(s);

function badgeToneColor(t, tone) {
  switch (tone) {
    case "r": return t.ansi4 ?? t.accent;
    case "w": return t.ansi3 ?? "#d4a656";
    case "x": return t.ansi5 ?? t.accent;
    case "inline": return "#7ca69c";
    case "warn": return "#d4a656";
    case "accent": return t.accent;
    default: return t.dim;
  }
}

function renderBadge(t, b) {
  const color = badgeToneColor(t, b.tone);
  const compact = b.text.length <= 2;
  const fill = b.tone === "dim" ? alpha(t.foreground, "10") : alpha(color, "1a");
  return h_flex().h(18).px(compact ? 0 : 5).when(compact, (el) => el.w(18)).flex_none()
    .items_center().justify_center().rounded(4).bg(fill)
    .child(mono(div().text_size(10).font_semibold().text_color(color).child(b.text)));
}

function normalizeKey(e) {
  if (typeof e === "string") return e;
  if (!e || e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt) return null;
  const printable = /^[\x21-\x7e]$/.test(e.key_char ?? "") ? e.key_char : null;
  if (printable) return printable;
  if (e.key === "g" && e.modifiers?.shift) return "G";
  return e.key ?? null;
}

export class FileBrowser {
  /**
   * @param {{
   *   mod: string,
   *   id?: string,
   *   adapter: any,
   *   actions?: typeof DEFAULT_ACTIONS,
   *   initialOpen?: string[],
   *   placeholder?: string,
   *   flatten?: boolean
   * }} opts
   * @param {any} [cx]
   */
  constructor(opts, cx = null) {
    this.mod = opts.mod;
    this.id = opts.id ?? "fb";
    this.adapter = opts.adapter ?? {};
    this.actions = opts.actions ?? DEFAULT_ACTIONS;
    this.placeholder = opts.placeholder ?? "Filter files…";
    this.flatten = opts.flatten !== false;

    this.roots = [];
    this.state = initialState(opts.initialOpen ?? []);
    this.rows = [];
    this.usingKeys = false;
    this.filterFocused = false;
    this.copied = false;
    this.copiedSeq = 0;
    this.annotating = false;

    // Preview payload state (loaded asynchronously when a preview opens).
    this.previewSeq = 0;
    this.previewData = null;
    this.width = 0;
    this.imageCache = new Map();
    this.cacheId = `${this.id.replace(/[^\w-]/g, "_")}-${Date.now().toString(36)}-${++cacheRun}`;
    this.cacheSerial = 0;

    // State buckets read/written by shared/list.js scrollList.
    this.listHeight = {};
    this.scrollTop = {};
    this.pointerY = {};

    this.listFocus = null;
    this.filterInput = null;
    if (cx) this.attach(cx);
  }

  /** Create GPUI retained handles inside the consumer View's `init`. */
  attach(cx) {
    if (this.listFocus) return;
    this.listFocus = cx.focus_handle();
    if (checking()) return;
    this.filterInput = InputState.new({ placeholder: this.placeholder });
    this.filterInput.on("change", (_e, cx) => {
      const q = this.filterInput.value();
      this.state = reduce(this.state, { type: "set-query", query: q }, this.rows);
      this.rebuildRows();
      cx.notify();
    });
    this.filterInput.on("submit", (_e, cx) => {
      this.usingKeys = true;
      this.listFocus?.focus();
      cx.notify();
    });
    this.filterInput.on("focus", (_e, cx) => { this.filterFocused = true; cx.notify(); });
    this.filterInput.on("blur", (_e, cx) => { this.filterFocused = false; cx.notify(); });
  }

  release() {
    this.filterInput?.release();
    this.filterInput = null;
    this.previewSeq++;
    if (this.imageCache.size && !checking()) {
      exec("sh", ["-c", 'for f in "$1"/"$2"-*; do [ ! -e "$f" ] || rm -f "$f"; done', "sh", `${appHome()}/${IMAGE_CACHE}`, this.cacheId]).catch(() => {});
    }
    this.imageCache.clear();
  }

  /** An image file as the appHome()-relative path image() can load, linked once per file; null when that fails. */
  async cachedImage(local, name) {
    if (!local) return null;
    if (this.imageCache.has(local)) return this.imageCache.get(local);
    if (checking()) return null;
    const safe = `${this.cacheId}-${++this.cacheSerial}-${String(name || local.split("/").at(-1)).replace(/[^\w.-]/g, "_").slice(-80)}`;
    const out = await exec("sh", ["-c", 'mkdir -p "$1" && [ -f "$2" ] && { ln -f "$2" "$1/$3" 2>/dev/null || cp -f "$2" "$1/$3"; } && printf ok', "sh", `${appHome()}/${IMAGE_CACHE}`, local, safe])
      .catch(() => ({ stdout: "" }));
    if (String(out?.stdout ?? "").trim() !== "ok") return null;
    const rel = `${IMAGE_CACHE}/${safe}`;
    this.imageCache.set(local, rel);
    return rel;
  }

  /** Prev/Next over the visible files of the opened file's kind. */
  previewNav() {
    return previewSequence(this.rows, this.state.preview?.id ?? null);
  }

  /** Open the previous (-1) or next (1) file of the same kind; false at either end. */
  stepPreview(d, cx) {
    const prevId = this.state.preview?.id;
    this.state = reduce(this.state, { type: "step", d }, this.rows);
    if (!this.state.preview?.id || this.state.preview.id === prevId) return false;
    const nextNode = this.previewNode();
    if (nextNode) this.loadPreview(nextNode, cx);
    cx.notify();
    return true;
  }

  focusList() { this.listFocus?.focus(); }
  focusFilter() { this.filterInput?.focus(); }
  isPreviewOpen() { return Boolean(this.state.preview); }
  isExpanded() { return Boolean(this.state.preview?.expanded); }
  selectedNode() {
    const r = this.rows.find((x) => x.id === this.state.sel);
    return r?.node ?? null;
  }
  previewNode() {
    return this.state.preview ? findNodeById(this.roots, this.state.preview.id) : null;
  }

  allActions() {
    return [...this.actions, ...(this.adapter.extraActions ?? [])];
  }

  extraKeyMap() {
    const map = {};
    for (const a of this.adapter.extraActions ?? []) {
      if (a.key) map[a.key] = a.id;
    }
    return Object.keys(map).length ? map : null;
  }

  canAct(actionId, node) {
    if (!node || node.kind === "folder") return false;
    if (this.adapter.canAct) {
      const override = this.adapter.canAct(actionId, node);
      if (typeof override === "boolean") return override;
    }
    return defaultCanAct(actionId, node, { machine: this.adapter.machine?.() ?? null });
  }

  rebuildRows() {
    this.rows = buildRows(this.roots, {
      open: this.state.open,
      query: this.state.query,
      flatten: this.flatten,
    });
    const hasPreviewNode = this.state.preview ? Boolean(findNodeById(this.roots, this.state.preview.id)) : true;
    this.state = reduce(this.state, { type: "sync", hasPreviewNode }, this.rows);
  }

  /** Replace roots while keeping open folders, selection, and preview by id. */
  setRoots(roots, cx) {
    this.roots = roots ?? [];
    const prevId = this.state.preview?.id ?? null;
    this.rebuildRows();
    if (prevId && !this.state.preview) {
      this.previewData = null;
      this.adapter.onClosePreview?.(cx);
    }
    cx?.notify?.();
  }

  setPreviewMode(mode, cx) {
    if (!this.state.preview) return;
    this.state = { ...this.state, preview: { ...this.state.preview, mode } };
    cx?.notify?.();
  }

  setExpanded(expanded, cx) {
    if (!this.state.preview) return;
    this.state = { ...this.state, preview: { ...this.state.preview, expanded: Boolean(expanded) } };
    cx?.notify?.();
  }

  setPreviewText(text) {
    if (this.previewData) this.previewData = { ...this.previewData, text, loading: false, error: "" };
  }

  /** Open preview for a node (or node id). */
  openPreview(nodeOrId, cx, opts = {}) {
    const node = typeof nodeOrId === "string" ? findNodeById(this.roots, nodeOrId) : nodeOrId;
    if (!node || node.kind === "folder") return;
    if (node.kind === "url" && !this.adapter.renderPreview) {
      this.runAction("open", node, cx);
      return;
    }
    const mode = opts.mode ?? "preview";
    const expanded = opts.expanded ?? this.state.preview?.expanded ?? false;
    this.state = { ...this.state, sel: node.id, preview: { id: node.id, expanded, mode } };
    this.loadPreview(node, cx);
    cx.notify();
  }

  closePreview(cx) {
    if (!this.state.preview) return;
    this.previewSeq++;
    this.state = reduce(this.state, { type: "close-preview" }, this.rows);
    this.previewData = null;
    this.adapter.onClosePreview?.(cx);
    this.listFocus?.focus();
    cx.notify();
  }

  loadPreview(node, cx) {
    const seq = ++this.previewSeq;
    const kind = previewKind(node);
    this.previewData = { id: node.id, kind, loading: true, text: null, imagePath: null, error: "" };
    if (this.adapter.onPreviewOpen) {
      this.adapter.onPreviewOpen(node, this.state.preview, cx);
    }
    if (kind === "url") {
      this.previewData = { id: node.id, kind, loading: false, text: null, imagePath: null, error: "" };
      return;
    }
    cx.spawn(async (cx) => {
      try {
        if (this.adapter.loadPreview) {
          const custom = await this.adapter.loadPreview(node);
          if (this.previewSeq !== seq) return;
          if (custom !== undefined) {
            this.previewData = { id: node.id, kind, loading: false, text: custom.text ?? null, imagePath: custom.imagePath ?? null, error: custom.error ?? "" };
            cx.notify();
            return;
          }
        }
        if (kind === "image") {
          const local = (await this.adapter.localPath?.(node)) ?? node.path;
          if (this.previewSeq !== seq) return;
          const rel = local ? await this.cachedImage(local, node.name) : null;
          if (this.previewSeq !== seq) return;
          this.previewData = {
            id: node.id,
            kind,
            loading: false,
            text: null,
            imagePath: rel,
            error: !local ? "Image is not available locally." : rel ? "" : "Couldn't load the image.",
          };
          cx.notify();
          return;
        }
        // Video, audio, PDF and other binaries show a metadata card: their bytes are never read as text.
        if (!isTextKind(kind)) {
          this.previewData = { id: node.id, kind, loading: false, text: null, imagePath: null, error: "" };
          cx.notify();
          return;
        }
        const on = this.adapter.machine?.() ?? null;
        const text = await readTextFile(node.path, { on });
        if (this.previewSeq !== seq) return;
        this.previewData = {
          id: node.id,
          kind,
          loading: false,
          text: text ?? "",
          imagePath: null,
          error: text == null ? "It doesn't exist yet." : "",
        };
      } catch (e) {
        if (this.previewSeq !== seq) return;
        this.previewData = {
          id: node.id,
          kind,
          loading: false,
          text: null,
          imagePath: null,
          error: String(e?.message ?? e),
        };
      }
      cx.notify();
    });
  }

  runAction(actionId, node, cx) {
    if (!node || !this.canAct(actionId, node)) return;
    if (actionId === "preview") {
      this.openPreview(node, cx);
      return;
    }
    const extra = (this.adapter.extraActions ?? []).find((a) => a.id === actionId);
    if (extra?.run) {
      extra.run(node, { browser: this, cx, previewData: this.previewData });
      return;
    }
    const custom = this.actions.find((a) => a.id === actionId);
    if (custom?.run) {
      custom.run(node, { browser: this, cx, previewData: this.previewData });
      return;
    }
    cx.spawn(async (cx) => {
      await runDefaultAction(actionId, node, {
        mod: this.mod,
        cx,
        adapter: this.adapter,
        onCopied: () => {
          const seq = ++this.copiedSeq;
          this.copied = true;
          cx.notify();
          cx.timer.after(1200, (cx) => {
            if (this.copiedSeq === seq) { this.copied = false; cx.notify(); }
          });
        },
        onAnnotateBusy: (busy) => {
          this.annotating = busy;
          cx.notify();
        },
      });
    });
  }

  /** Forward keyboard events here from the consumer's `on_key_down`. Returns true when handled. */
  key(e, cx) {
    if (this.adapter.handleKey?.(e, this.state, cx)) return true;
    // Never intercept typing while a consumer-supplied inline editor is active.
    if (this.state.preview?.mode === "edit") return false;

    const key = normalizeKey(e);
    if (!key) return false;

    if (this.filterFocused) {
      if (key === "escape") {
        if (this.state.query) {
          this.filterInput?.set_value("");
          this.state = reduce(this.state, { type: "clear-query" }, this.rows);
          this.rebuildRows();
        } else {
          this.listFocus?.focus();
        }
        cx.notify();
        return true;
      }
      if (key === "enter" || key === "down" || key === "ArrowDown") {
        this.usingKeys = true;
        this.listFocus?.focus();
        cx.notify();
        return true;
      }
      return false;
    }

    const inPreview = Boolean(this.state.preview);
    const activeRow = this.rows.find((r) => r.id === (inPreview ? this.state.preview.id : this.state.sel)) ?? null;
    const intent = keyIntent(key, activeRow, { inPreview, extraKeys: this.extraKeyMap() });
    if (!intent) return false;

    this.usingKeys = true;

    if (intent.type === "filter") {
      this.filterInput?.focus();
      cx.notify();
      return true;
    }
    if (intent.type === "escape") {
      if (this.state.query) {
        this.filterInput?.set_value("");
        this.state = reduce(this.state, { type: "clear-query" }, this.rows);
        this.rebuildRows();
        cx.notify();
      } else {
        this.adapter.onEscape?.(cx);
      }
      return true;
    }
    if (intent.type === "close-preview") {
      this.closePreview(cx);
      return true;
    }
    if (intent.type === "preview") {
      if (activeRow && !activeRow.isFolder) this.openPreview(activeRow.node, cx);
      return true;
    }
    if (intent.type === "action") {
      const target = inPreview ? this.previewNode() : activeRow?.node;
      if (target && !target.kind?.includes("folder") && this.canAct(intent.id, target)) {
        this.runAction(intent.id, target, cx);
        return true;
      }
      return false;
    }
    if (intent.type === "step") {
      this.stepPreview(intent.d, cx);
      return true;
    }

    this.state = reduce(this.state, intent, this.rows);
    if (intent.type === "fold" || intent.type === "unfold" || intent.type === "toggle") {
      this.rebuildRows();
    }
    cx.notify();
    return true;
  }

  render(t, cx) {
    const preview = this.state.preview;
    const pNode = preview ? this.previewNode() : null;
    const root = v_flex().id(`${this.id}-root`).flex_1().min_h(0).w_full()
      .on_size_change((size, cx) => { const w = size.width / zoom(); if (Math.abs(w - this.width) > 1) { this.width = w; cx.notify(); } })
      .when(Boolean(this.listFocus), (el) => el.track_focus(this.listFocus))
      .on_key_down((e, cx) => { if (this.key(e, cx)) cx.stop_propagation(); })
      .when(!(preview && pNode && preview.expanded), (el) => el.on_mouse_down("left", () => { if (!this.filterFocused) this.listFocus?.focus(); }));

    if (preview && pNode && preview.expanded) return root.child(this.renderPreviewPane(t, pNode, preview, cx));

    if (preview && pNode && this.width >= SIDE_SPLIT_WIDTH) {
      return root.child(h_flex().id(`${this.id}-side`).flex_1().min_h(0).w_full()
        .child(v_flex().id(`${this.id}-list-col`).w("38%").min_w(220).max_w(380).h_full().min_h(0)
          .child(this.renderFilterBar(t))
          .child(div().id(`${this.id}-list-wrap`).flex_1().min_h(0).w_full().py(4)
            .child(this.rows.length ? this.renderTree(t) : this.renderEmpty(t))))
        .child(div().id(`${this.id}-split-pane`).flex_1().min_w(0).h_full().min_h(0).border_l(1).border_color(t.border)
          .child(this.renderPreviewPane(t, pNode, preview, cx))));
    }

    const selRow = this.rows.find((r) => r.id === this.state.sel) ?? null;
    const selFile = selRow && !selRow.isFolder ? selRow.node : null;

    return root
      .child(this.renderFilterBar(t))
      .child(div().id(`${this.id}-list-wrap`).flex_1().min_h(preview ? 110 : 0).w_full().py(4)
        .child(this.rows.length ? this.renderTree(t) : this.renderEmpty(t)))
      .when(Boolean(preview && pNode), (el) => el
        .child(div().id(`${this.id}-split-pane`).h("58%").min_h(160).w_full().border_t(1).border_color(t.border)
          .child(this.renderPreviewPane(t, pNode, preview, cx))))
      .when(!preview && Boolean(selFile), (el) => el.child(this.renderActionBar(t, selFile)))
      .when(!preview, (el) => el.child(this.renderHintBar(t)));
  }

  renderFilterBar(t) {
    const hasQuery = Boolean(this.state.query);
    return div().id(`${this.id}-filter-wrap`).flex_none().px(10).pt(6).pb(4)
      .child(h_flex().id(`${this.id}-filter`).w_full().h(26).px(8).gap(6).items_center().rounded(6).border_1()
        .border_color(this.filterFocused ? t.accent : alpha(t.foreground, "14"))
        .bg(this.filterFocused ? t.background : alpha(t.foreground, "0a"))
        .on_mouse_down("left", (_e, cx) => { this.filterInput?.focus(); cx.stop_propagation(); })
        .on_key_down((e, cx) => {
          if (e.key === "escape" || e.key === "enter" || e.key === "down" || e.key === "ArrowDown") {
            if (this.key(e, cx)) cx.stop_propagation();
          }
        })
        .child(svg(`${this.mod}/icons/search.svg`).size(12).flex_none().text_color(this.filterFocused ? t.foreground : t.dim))
        .when(Boolean(this.filterInput), (el) => el.child(Input.new(this.filterInput).flex_1().min_w(0).h_full().text_size(12)))
        .when(hasQuery, (el) => el.child(h_flex().id(`${this.id}-filter-clear`).size(18).flex_none().items_center().justify_center().rounded(4)
          .cursor_pointer().role("button").accessibility_label("Clear filter").tooltip("Clear filter (esc)")
          .hover((s) => s.bg(alpha(t.foreground, "12")))
          .on_click((_e, cx) => {
            this.filterInput?.set_value("");
            this.state = reduce(this.state, { type: "clear-query" }, this.rows);
            this.rebuildRows();
            this.listFocus?.focus();
            cx.notify();
          })
          .child(svg(`${this.mod}/icons/x.svg`).size(11).flex_none().text_color(t.dim))))
        .when(!hasQuery && !this.filterFocused, (el) => el.child(keycap("/", t))));
  }

  renderTree(t) {
    const at = this.state.sel ? this.rows.findIndex((r) => r.id === this.state.sel) : -1;
    return scrollList(this, `${this.id}-list`, {
      count: this.rows.length,
      row: ROW_H,
      at,
      draw: (i) => this.renderRow(t, this.rows[i], i),
      wheeled: () => {},
    }).size_full();
  }

  renderRow(t, row, i) {
    const node = row.node;
    const selected = row.id === this.state.sel;
    const focused = selected && this.usingKeys && Boolean(this.listFocus?.is_focused());
    const missing = !row.isFolder && node.exists === false;
    const guides = Array.from({ length: row.depth }, (_, level) =>
      div().absolute().top(0).bottom(0).left(PAD_X + level * INDENT + 6).w(1).bg(alpha(t.foreground, "14")));

    const iconName = row.isFolder
      ? (row.isOpen ? "folder-open" : "folder")
      : (node.icon ?? (node.kind === "url" ? "link" : node.editable === false ? "lock" : "file-text"));

    const trailing = this.adapter.rowTrailing?.(node, t) ?? null;

    return h_flex().id(`${this.id}-row-${i}`).relative().h(ROW_H).mx(4).pl(PAD_X + row.depth * INDENT).pr(10).gap(6)
      .items_center().rounded(5).text_size(12).cursor_pointer()
      .when(selected, (el) => el.bg(alpha(t.foreground, "16")))
      .when(!selected, (el) => el.hover((s) => s.bg(alpha(t.foreground, "0a"))))
      .on_mouse_down("left", (e, cx) => {
        this.usingKeys = false;
        this.listFocus?.focus();
        if (row.isFolder) {
          this.state = reduce(this.state, { type: "toggle", id: row.id }, this.rows);
          this.rebuildRows();
          cx.notify();
        } else {
          this.state = reduce(this.state, { type: "select", id: row.id }, this.rows);
          if ((e.click_count ?? 1) >= 2) {
            this.openPreview(node, cx);
          } else {
            cx.notify();
          }
        }
        cx.stop_propagation();
      })
      .children(guides)
      .when(row.isFolder, (el) => el
        .child(svg(`${this.mod}/icons/${row.isOpen ? "chevron-down" : "chevron-right"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(svg(`${this.mod}/icons/${iconName}.svg`).size(13).flex_none().text_color(t.dim))
        .child(div().min_w(0).truncate().font_medium().text_color(t.foreground).child(row.displayName))
        .when(Boolean(node.subtitle), (sub) => sub.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(node.subtitle)))
        .child(div().flex_1())
        .child(mono(div().flex_none().text_size(11).text_color(t.dim).child(String(row.count)))))
      .when(!row.isFolder, (el) => el
        .when(Boolean(node.badges?.length), (bEl) => bEl.children(node.badges.map((b) => renderBadge(t, b))))
        .when(!node.badges?.length, (iEl) => iEl.child(svg(`${this.mod}/icons/${iconName}.svg`).size(13).flex_none().text_color(t.dim)))
        .child(div().min_w(0).truncate().text_color(missing ? t.dim : t.foreground).child(node.name))
        .when(Boolean(node.subtitle), (sub) => sub.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(node.subtitle)))
        .child(div().flex_1())
        .when(Boolean(trailing), (tr) => tr.child(trailing))
        .when(Boolean(node.meta), (mEl) => mEl.child(mono(div().flex_none().text_size(11).text_color(t.dim).child(node.meta)))))
      .when(focused, (el) => el.child(div().absolute().inset_0().rounded(5).border_1().border_color(t.accent)));
  }

  renderEmpty(t) {
    const filtered = Boolean(this.state.query);
    return v_flex().id(`${this.id}-empty`).size_full().items_center().justify_center().gap(6).px(20).text_center()
      .child(svg(`${this.mod}/icons/${filtered ? "search" : "folder"}.svg`).size(18).text_color(t.dim))
      .child(div().text_size(12).text_color(t.dim).child(filtered ? `No files match "${this.state.query}"` : "No files here"));
  }

  renderActionBar(t, node) {
    const homeDir = this.adapter.homeDir?.() ?? home();
    const shownPath = node.kind === "url" ? (node.url ?? "") : shortPath(node.path ?? "", homeDir);
    const available = this.allActions().filter((a) => this.canAct(a.id, node));

    return v_flex().id(`${this.id}-action-bar`).flex_none().px(12).pt(8).pb(8).gap(6).border_t(1).border_color(t.border)
      .child(h_flex().items_center().gap(6)
        .when(Boolean(node.badges?.length), (bEl) => bEl.children(node.badges.map((b) => renderBadge(t, b))))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(node.name))
        .when(Boolean(node.meta), (mEl) => mEl.child(mono(div().flex_none().text_size(11).text_color(t.dim).child(node.meta)))))
      .when(Boolean(shownPath), (el) => el.child(mono(div().w_full().truncate().text_size(11).text_color(t.dim).tooltip(shownPath).child(shownPath))))
      .child(h_flex().id(`${this.id}-action-btns`).flex_wrap().gap(5)
        .children(available.map((a) => this.renderActionButton(t, a, node))));
  }

  renderActionButton(t, action, node) {
    const isCopy = action.id === "copy";
    const isAnnotate = action.id === "annotate";
    const text = isCopy && this.copied ? "Copied" : (isAnnotate && this.annotating ? "Starting…" : action.label);
    const icon = isCopy && this.copied ? "check" : (isAnnotate && this.annotating ? "loader-circle" : action.icon);
    const keyLabel = action.keyLabel ?? action.key ?? "";
    const primary = Boolean(action.primary);

    return h_flex().id(`${this.id}-act-${action.id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
      .text_size(11).font_medium().cursor_pointer().role("button").accessibility_label(action.label)
      .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.9)))
      .when(!primary, (el) => el.bg(t.raised).border_1().border_color(t.input).text_color(t.foreground).hover((s) => s.opacity(0.9)))
      .on_click((_e, cx) => { cx.stop_propagation(); this.runAction(action.id, node, cx); })
      .when(Boolean(icon), (el) => el.child(svg(`${this.mod}/icons/${icon}.svg`).size(12).flex_none().text_color(primary ? t.solid_foreground : t.muted)))
      .child(div().child(text))
      .when(Boolean(keyLabel), (el) => el.child(mono(div().text_size(10).text_color(primary ? alpha(t.solid_foreground, "bf") : t.dim).child(keyLabel))));
  }

  renderHintBar(t) {
    const pair = (keys, label) => h_flex().items_center().gap(4)
      .children(keys.map((k) => keycap(k, t)))
      .child(div().text_size(10).text_color(t.dim).child(label));
    return h_flex().id(`${this.id}-hints`).flex_none().px(12).py(6).gap(10).flex_wrap().items_center()
      .border_t(1).border_color(alpha(t.border, "80"))
      .child(pair(["j", "k"], "move"))
      .child(pair(["h", "l"], "fold"))
      .child(pair(["↵"], "preview"))
      .child(pair(["/"], "filter"))
      .child(pair(["esc"], "terminal"));
  }

  renderPreviewPane(t, node, preview, cx) {
    const custom = this.adapter.renderPreview?.(node, { preview, data: this.previewData }, t, cx);
    if (custom) return custom;

    const data = this.previewData;
    const kind = data?.kind ?? previewKind(node);
    const homeDir = this.adapter.homeDir?.() ?? home();
    const shownPath = node.kind === "url" ? (node.url ?? "") : shortPath(node.path ?? "", homeDir);
    const canSource = (kind === "markdown" || kind === "html") && data?.text != null;

    const off = alpha(t.foreground, "30");
    const iconBtn = (id, icon, tipText, act, disabled = false) => h_flex().id(`${this.id}-pv-${id}`).size(24).flex_none().items_center().justify_center().rounded(5)
      .role("button").accessibility_label(tipText).tooltip(tipText)
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(alpha(t.foreground, "10")))
        .on_click((_e, cx) => { cx.stop_propagation(); act(cx); }))
      .child(svg(`${this.mod}/icons/${icon}.svg`).size(12).flex_none().text_color(disabled ? off : t.muted));

    const nav = this.previewNav();
    const showNav = nav.index >= 0 && nav.total > 1;
    const navPos = showNav ? `${nav.index + 1} / ${nav.total}` : "";

    const extras = (this.adapter.extraActions ?? []).filter((a) => this.canAct(a.id, node));

    const header = h_flex().id(`${this.id}-pv-head`).flex_none().h(34).px(8).gap(4).items_center()
      .border_b(1).border_color(t.border)
      .child(h_flex().id(`${this.id}-pv-back`).h(24).px(6).gap(4).flex_none().items_center().rounded(5)
        .bg(alpha(t.foreground, "0a")).text_size(11).font_medium().text_color(t.foreground).cursor_pointer()
        .role("button").accessibility_label("Close preview").tooltip("Close preview (esc)")
        .hover((s) => s.bg(alpha(t.foreground, "14")))
        .on_click((_e, cx) => { cx.stop_propagation(); this.closePreview(cx); })
        .child(svg(`${this.mod}/icons/arrow-left.svg`).size(12).flex_none().text_color(t.muted))
        .child(div().child("Back")))
      .child(div().id(`${this.id}-pv-name`).flex_1().min_w(0).px(4).truncate().text_size(12).font_medium().text_color(t.foreground).tooltip(shownPath).child(node.name))
      .when(showNav, (el) => el
        .child(iconBtn("prev", "chevron-left", "Previous (← or [)", (cx) => this.stepPreview(-1, cx), !nav.prev))
        .child(mono(div().id(`${this.id}-pv-pos`).flex_none().px(2).text_size(11).text_color(t.muted).child(navPos)))
        .child(iconBtn("next", "chevron-right", "Next (→ or ])", (cx) => this.stepPreview(1, cx), !nav.next))
        .child(div().w(1).h(14).mx(2).flex_none().bg(alpha(t.foreground, "14"))))
      .children(extras.map((a) => h_flex().id(`${this.id}-pv-extra-${a.id}`).h(22).px(7).gap(4).flex_none().items_center().rounded(5)
        .bg(t.raised).border_1().border_color(t.input).text_size(11).font_medium().text_color(t.foreground).cursor_pointer()
        .role("button").accessibility_label(a.label).tooltip(`${a.label}${a.keyLabel ? ` (${a.keyLabel})` : ""}`)
        .hover((s) => s.opacity(0.9))
        .on_click((_e, cx) => { cx.stop_propagation(); this.runAction(a.id, node, cx); })
        .when(Boolean(a.icon), (el) => el.child(svg(`${this.mod}/icons/${a.icon}.svg`).size(11).flex_none().text_color(t.muted)))
        .child(div().child(a.label))))
      .when(canSource, (el) => el.child(iconBtn("source", preview.mode === "source" ? "eye" : "code-xml", preview.mode === "source" ? "Rendered preview (s)" : "View source (s)", (cx) => {
        this.state = reduce(this.state, { type: "source" }, this.rows);
        cx.notify();
      })))
      .when(this.canAct("annotate", node), (el) => el.child(iconBtn("annotate", this.annotating ? "loader-circle" : "plannotator", "Annotate in Plannotator (a)", (cx) => this.runAction("annotate", node, cx))))
      .when(this.canAct("nvim", node), (el) => el.child(iconBtn("nvim", "square-pen", "Open in Neovim (e)", (cx) => this.runAction("nvim", node, cx))))
      .when(this.canAct("open", node), (el) => el.child(iconBtn("open", "app-window", "Open in Default app (o)", (cx) => this.runAction("open", node, cx))))
      .when(this.canAct("copy", node), (el) => el.child(iconBtn("copy", this.copied ? "check" : "copy", this.copied ? "Copied" : "Copy path (y)", (cx) => this.runAction("copy", node, cx))))
      .child(iconBtn("expand", preview.expanded ? "minimize-2" : "maximize-2", preview.expanded ? "Split view (f)" : "Expand preview (f)", (cx) => {
        this.state = reduce(this.state, { type: "expand" }, this.rows);
        cx.notify();
      }));

    let body;
    if (!data || data.loading) {
      body = h_flex().id(`${this.id}-pv-loading`).flex_1().items_center().justify_center().gap(6)
        .child(svg(`${this.mod}/icons/loader-circle.svg`).size(14).text_color(t.working ?? t.dim))
        .child(div().text_size(12).text_color(t.dim).child("Loading preview…"));
    } else if (data.error) {
      body = v_flex().id(`${this.id}-pv-error`).flex_1().items_center().justify_center().gap(6).px(20).text_center()
        .child(div().text_size(12).font_medium().text_color(t.foreground).child("Couldn't preview file"))
        .child(div().text_size(11).text_color(t.dim).child(data.error));
    } else if (kind === "image" && data.imagePath) {
      const pillBtn = (id, icon, text, disabled, d) => h_flex().id(`${this.id}-pv-pill-${id}`).h(24).px(8).gap(4).flex_none().items_center().rounded(12)
        .role("button").accessibility_label(text).text_size(11).font_medium().text_color(disabled ? off : t.muted)
        .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(alpha(t.foreground, "10")).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.stepPreview(d, cx); }))
        .when(d < 0, (el) => el.child(svg(`${this.mod}/icons/${icon}.svg`).size(12).flex_none().text_color(disabled ? off : t.muted)))
        .child(div().child(text))
        .when(d > 0, (el) => el.child(svg(`${this.mod}/icons/${icon}.svg`).size(12).flex_none().text_color(disabled ? off : t.muted)));
      // image(), not svg(): svg() draws a theme-tinted mask, image() keeps an SVG's own colours.
      body = v_flex().id(`${this.id}-pv-img`).flex_1().min_h(0).w_full().p(12).gap(10).items_center()
        .child(h_flex().flex_1().min_h(0).w_full().items_center().justify_center()
          .child(image(data.imagePath).max_w_full().max_h_full()))
        .when(showNav, (el) => el.child(h_flex().id(`${this.id}-pv-pill`).flex_none().h(32).px(4).gap(2).items_center().rounded(16)
          .bg(alpha(t.foreground, "0a")).border_1().border_color(alpha(t.foreground, "14"))
          .child(pillBtn("prev", "chevron-left", "Prev", !nav.prev, -1))
          .child(mono(div().px(8).text_size(11).text_color(t.foreground).child(navPos)))
          .child(pillBtn("next", "chevron-right", "Next", !nav.next, 1))));
    } else if (kind === "html" && preview.mode === "preview") {
      body = this.renderHtmlCard(t, node, data);
    } else if (!isTextKind(kind)) {
      body = this.renderMetaCard(t, node, kind, shownPath);
    } else if (kind === "markdown" && preview.mode === "preview") {
      body = div().id(`${this.id}-pv-md`).flex_1().min_h(0).overflow_y_scrollbar().px(12).py(10)
        .child(TextView.markdown(`${this.id}-md-${this.previewSeq}-${node.id}`, data.text ?? "").selectable(true).scrollable(false).text_size(13));
    } else {
      const lang = codeFenceLang(node.name);
      const fence = "```" + lang + "\n" + (data.text ?? "") + "\n```";
      body = div().id(`${this.id}-pv-code`).flex_1().min_h(0).overflow_y_scrollbar().px(12).py(10).text_size(12).font_family(monoFont())
        .child(TextView.markdown(`${this.id}-code-${this.previewSeq}-${node.id}`, fence).selectable(true).scrollable(false));
    }

    return v_flex().id(`${this.id}-pv`).size_full().min_h(0).bg(t.background)
      .on_mouse_down("left", (_e, cx) => { this.listFocus?.focus(); cx.stop_propagation(); })
      .child(header)
      .child(body);
  }

  cardButton(t, id, icon, label, act, primary = false) {
    return h_flex().id(`${this.id}-pv-card-${id}`).h(26).px(9).gap(5).flex_none().items_center().rounded(6).text_size(11).font_medium()
      .cursor_pointer().role("button").accessibility_label(label)
      .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, (el) => el.bg(t.raised).border_1().border_color(t.input).text_color(t.foreground))
      .hover((s) => s.opacity(0.9))
      .on_click((_e, cx) => { cx.stop_propagation(); act(cx); })
      .child(svg(`${this.mod}/icons/${icon}.svg`).size(12).flex_none().text_color(primary ? t.solid_foreground : t.muted))
      .child(div().child(label));
  }

  // An HTML page as a card, never its minified text: its title and size, Open in browser, Annotate, View source.
  renderHtmlCard(t, node, data) {
    const text = data?.text ?? "";
    const title = htmlTitle(text) || node.name;
    const bytes = node.data?.bytes || text.length;
    const extra = node.data?.bundle ? ` · studio, ${node.data.childCount} files` : "";
    const on = this.adapter.machine?.() ?? null;
    return v_flex().id(`${this.id}-pv-html`).flex_1().min_h(0).items_center().justify_center().gap(10).px(20).text_center()
      .child(svg(`${this.mod}/icons/app-window.svg`).size(22).text_color(t.dim))
      .child(div().id(`${this.id}-pv-html-title`).max_w_full().text_size(14).font_semibold().text_color(t.foreground).child(title))
      .child(mono(div().text_size(11).text_color(t.dim).child(`HTML · ${humanBytes(bytes)}${extra}`)))
      .child(h_flex().id(`${this.id}-pv-html-acts`).flex_wrap().justify_center().gap(6)
        .child(this.cardButton(t, "browser", "external-link", "Open in browser", () => openInBrowser(node.path, { on }), true))
        .when(this.canAct("annotate", node), (el) => el.child(this.cardButton(t, "annotate", this.annotating ? "loader-circle" : "plannotator", "Annotate", (cx) => this.runAction("annotate", node, cx))))
        .child(this.cardButton(t, "source", "code-xml", "View source", (cx) => {
          this.state = reduce(this.state, { type: "source" }, this.rows);
          cx.notify();
        })));
  }

  // Video, audio, PDF or another binary: what it is and where, with Open; nothing read from it.
  renderMetaCard(t, node, kind, shownPath) {
    const what = { video: "Video", audio: "Audio", pdf: "PDF" }[kind] ?? (extOf(node.name) ? `${extOf(node.name).toUpperCase()} file` : "Binary file");
    const bytes = node.data?.bytes;
    return v_flex().id(`${this.id}-pv-meta`).flex_1().min_h(0).items_center().justify_center().gap(8).px(20).text_center()
      .child(svg(`${this.mod}/icons/file-text.svg`).size(22).text_color(t.dim))
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child(node.name))
      .child(mono(div().text_size(11).text_color(t.dim).child(bytes != null ? `${what} · ${humanBytes(bytes)}` : what)))
      .when(Boolean(shownPath), (el) => el.child(mono(div().max_w_full().truncate().text_size(10).text_color(t.dim).tooltip(shownPath).child(shownPath))))
      .child(div().text_size(11).text_color(t.dim).child("No preview here: open it in its app."))
      .when(this.canAct("open", node), (el) => el.child(this.cardButton(t, "open", "app-window", "Open in default app", (cx) => this.runAction("open", node, cx), true)));
  }
}
