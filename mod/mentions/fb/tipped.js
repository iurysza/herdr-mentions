// A control with tip.js's hover label, which wraps at 320 where Herdr's own `.tooltip()` is one line however long.
import { glow, tip } from "./tip.js";

/**
 * `el` lit in view.hot while the pointer's on it, labelled when there's a `label`. The label's wrapper takes el's place in its
 * row, so what el does there is said here: `grow` takes the spare width, `shrink` gives way, else it keeps its size. Inside the
 * wrapper el can't be sized by its parent's height (`h_full`). Not for one inside another: only one label shows.
 * @param {any} view @param {any} t @param {string} id @param {string} label @param {any} el
 * @param {{ grow?: boolean, shrink?: boolean, below?: boolean }} [o]
 */
export function tipped(view, t, id, label, el, { grow = false, shrink = false, ...options } = {}) {
  const lit = el.id(id).on_hover(glow(view, id));
  if (!label) return lit;
  const wrapped = tip(view, t, id, label, lit, options);
  return grow ? wrapped.flex_1().min_w(0) : shrink ? wrapped.min_w(0) : wrapped.flex_none().max_w_full();
}
