// The keyboard handed to a panel page. Herdr T3's ⌘2 and ⌃Tab ask for a page's slot by writing `t3.panelFocus`
// ({ slot, n, at }); the page's mod takes the keyboard once it's in front. This is that layout's shared/panel-focus.js, kept
// here because a mod can't import outside its folder. A command would be lost on a hidden copy, which hears none, and a render
// can't be counted on (a hidden copy isn't redrawn when the request is written), so the page watches from init with a timer.
import { shared, setShared, layout } from "herdr";

const KEY = "t3.panelFocus";
const PANEL_FOCUS_FRESH = 1500, PANEL_FOCUS_TICK = 100;

const findNode = (node, id) => node?.id === id ? node : (node?.children ?? []).reduce((hit, c) => hit ?? findNode(c, id), null);
export function slotInFront(slot) {
  const root = layout(), panel = findNode(root, "panel");
  return Boolean(panel && !panel.hidden && findNode(root, "panel-body")?.active === slot);
}

/** Asks `slot`'s page (the layout's "files", "mentions", ...) for the keyboard: for a page opened from this one. */
export function askPanelFocus(slot) {
  const now = Date.now();
  setShared(KEY, { slot, n: Math.max(now, Number(shared(KEY)?.n ?? 0) + 1), at: now });
}

/** Called from init: this page (`slot`) takes the keyboard for each request made for it, once, when it's in front. */
export function watchPanelFocus(view, slot, cx, handle) {
  return cx.timer.every(PANEL_FOCUS_TICK, (cx) => {
    const want = shared(KEY);
    if (!want || want.slot !== slot || view.panelFocused === want.n || Date.now() - want.at > PANEL_FOCUS_FRESH || !slotInFront(slot)) return;
    const h = handle();
    h.focus();
    if (h.is_focused()) { view.panelFocused = want.n; cx.notify(); }
  });
}
