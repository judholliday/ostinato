// Tips: the sentences on the pages that explain how something works ("Click a loop below to tighten
// or loosen its timing…") carry the class `tip`. With Show tips on they read as before; off, each
// shrinks to a small ? in its place that shows the same text on hover or click (style.css,
// `.tips-off .tip`), so the pages are quieter once you know your way around.
//
// One setting for every tab ('tips' in core/settings.js), switched in Setup. It starts on for someone
// new and off for someone who has used Ostinato before (any saved page settings).
import { setting, setSetting, onSetting } from './settings.js';

const knownUser = () => { try { return ['mkxl.seq.prefs', 'mkxl.lab.prefs', 'mkxl.jam.prefs', 'mkxl.rec.prefs'].some(k => localStorage.getItem(k) !== null); } catch { return false; } };

export const tipsOn = () => setting('tips') !== false;
export const setTips = on => setSetting('tips', !!on);

// The bubble shows the text from data-tip, kept up to date as pages redraw their tips.
function mark(el) {
  const text = el.textContent.replace(/\s+/g, ' ').trim();
  if (el.dataset.tip !== text) el.dataset.tip = text;
  if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
}
function markAll(root) {
  if (root.nodeType !== 1) return;
  if (root.classList.contains('tip')) mark(root);
  for (const el of root.querySelectorAll('.tip')) mark(el);
}

export function attachTips() {
  if (setting('tips') === undefined) setSetting('tips', !knownUser());
  const apply = () => document.documentElement.classList.toggle('tips-off', !tipsOn());
  apply();
  onSetting(name => { if (name === 'tips') apply(); });
  const start = () => {
    markAll(document.body);
    new MutationObserver(list => {
      for (const m of list) {
        const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        const tip = t?.closest?.('.tip');
        if (tip) mark(tip);
        for (const n of m.addedNodes) markAll(n);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  };
  // The bubble: one element placed under the ? (fixed, so a panel that clips its contents can't cut it off).
  let pop = null;
  const show = el => {
    if (!document.documentElement.classList.contains('tips-off')) return;
    pop ??= Object.assign(document.createElement('div'), { className: 'tip-pop', role: 'tooltip' });
    pop.textContent = el.dataset.tip || el.textContent;
    document.body.append(pop);
    const r = el.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left - 8))}px`;
    pop.style.top = `${r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
  };
  const hide = () => pop?.remove();
  addEventListener('pointerover', e => { const t = e.target.closest?.('.tip'); if (t) show(t); else hide(); });
  addEventListener('focusin', e => { const t = e.target.closest?.('.tip'); if (t) show(t); else hide(); });
  addEventListener('focusout', hide);
  addEventListener('scroll', hide, true);
  if (document.body) start(); else addEventListener('DOMContentLoaded', start);
}
