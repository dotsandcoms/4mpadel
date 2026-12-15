import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Compass, MapPin } from 'lucide-react';
import { buildTour } from './adminTourSteps.js';
import './AdminTour.css';

const dismissed = new Set();
function seen(key) {
  if (dismissed.has(key)) return true;
  try { return Boolean(localStorage.getItem(key)); }
  catch { return false; }
}

function visible(root, selector) {
  const node = root.querySelector(selector);
  // Navigation is expanded temporarily while its destinations are highlighted.
  if (!node || node.matches('[data-tour-page], .ap-logout')) return node;
  return node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' ? node : null;
}

// Use the browser's modal top layer, with a transparent window cut out over
// the real control. The entire workspace stays inert, including that control.
function positionGuide(dialog, root, step) {
  const card = dialog.querySelector('.ap-tour-card');
  const ring = dialog.querySelector('.ap-tour-ring');
  const target = step && visible(root, step.selector);
  const sidebar = target?.closest('#ap-navigation');
  root.toggleAttribute('data-tour-nav', Boolean(sidebar));
  const w = dialog.clientWidth;
  const h = dialog.clientHeight;
  const margin = 12;
  const gap = 20;
  const clamp = (v, end) => Math.max(margin, Math.min(v, end - margin));
  card.style.maxHeight = (h - 2 * margin) + 'px';
  const width = card.offsetWidth;
  let left = (w - width) / 2;
  let top = (h - card.offsetHeight) / 2;
  ring.hidden = !target;
  if (target) {
    const nav = target.closest('.ap-sidebar-nav');
    if (nav) {
      const box = nav.getBoundingClientRect();
      const y = target.getBoundingClientRect().top - box.top;
      nav.scrollTop += y - Math.min(box.height / 2, h * 0.23) + target.offsetHeight / 2;
    }
    if (target.closest('#admin-preview-content')) {
      const fixed = root.querySelector('.ap-topbar').offsetHeight;
      const bounds = target.getBoundingClientRect();
      if (bounds.top < fixed + margin || bounds.bottom > h - margin) {
        window.scrollBy({ top: bounds.top - fixed - 18, behavior: 'instant' });
      }
    }
    const box = target.getBoundingClientRect();
    const x = Math.max(4, box.left - 4);
    const y = Math.max(4, box.top - 4);
    const right = Math.min(w - 4, box.right + 4);
    const bottom = Math.min(h - 4, box.bottom + 4);
    Object.assign(ring.style, { left: x + 'px', top: y + 'px', width: (right - x) + 'px', height: (bottom - y) + 'px' });
    if (right + gap + width + margin <= w || x - gap - width >= margin) {
      left = right + gap + width + margin <= w ? right + gap : x - gap - width;
      top = clamp((y + bottom - card.offsetHeight) / 2, h - card.offsetHeight);
    } else {
      const below = h - bottom >= y;
      const space = (below ? h - bottom : y) - gap - margin;
      // For short landscape screens, keep the instructions scrollable.
      card.style.maxHeight = Math.min(h - 2 * margin, Math.max(90, space)) + 'px';
      top = clamp(below ? bottom + gap : y - gap - card.offsetHeight, h - card.offsetHeight);
      left = clamp((x + right - width) / 2, w - width);
    }
  }
  Object.assign(card.style, { left: left + 'px', top: top + 'px' });
}

function Guide({ root, guide, refresh, onDismiss }) {
  const dialogRef = useRef(null);
  const title = useId();
  const [index, setIndex] = useState(-1);
  const [pageOnly, setPageOnly] = useState(false);
  const { steps, local } = guide;
  const route = pageOnly ? local : steps;
  const step = route[index];
  const Icon = step?.icon || Compass;
  const last = index === route.length - 1;

  // Lazy workspaces can finish rendering after the welcome card opens.
  // Freeze the route when the user starts so step numbers stay consistent.
  useEffect(() => {
    if (index !== -1) return;
    const observer = new MutationObserver(refresh);
    observer.observe(root.querySelector('#admin-preview-content'), { childList: true, subtree: true });
    refresh();
    return () => observer.disconnect();
  }, [index, root, refresh]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const nav = root.querySelector('.ap-sidebar-nav');
    const navTop = nav.scrollTop;
    const scroll = window.scrollY;
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      root.removeAttribute('data-tour-nav');
      dialog.close();
      nav.scrollTop = navTop;
      window.scrollTo({ top: scroll, behavior: 'instant' });
      const restore = previous === document.body ? root.querySelector('.ap-tour-launch') : previous;
      restore?.focus({ preventScroll: true });
    };
  }, [root]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const position = () => positionGuide(dialog, root, step);
    const observer = new ResizeObserver(position);
    observer.observe(dialog);
    observer.observe(dialog.querySelector('.ap-tour-card'));
    const target = step && visible(root, step.selector);
    if (target) observer.observe(target);
    position();
    dialog.querySelector('.ap-tour-card').scrollTop = 0;
    if (document.activeElement !== dialog.querySelector('.ap-tour-jump')) {
      dialog.querySelector('.ap-tour-next').focus({ preventScroll: true });
    }
    return () => observer.disconnect();
  }, [root, step]);

  const next = () => last ? onDismiss('finished') : setIndex(index + 1);
  const back = () => {
    if (index === 0) setPageOnly(false);
    setIndex(Math.max(-1, index - 1));
  };
  const keyboard = event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Tab') {
      const first = dialogRef.current.querySelector('.ap-tour-skip');
      const lastButton = dialogRef.current.querySelector('.ap-tour-next');
      if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === lastButton)) {
        event.preventDefault();
        (event.shiftKey ? lastButton : first).focus();
      }
    }
    if (event.target.tagName === 'SELECT' || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowRight' && !last) next();
    if (event.key === 'ArrowLeft') back();
  };
  return <dialog ref={dialogRef} className="ap-tour" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onDismiss('skipped'); }} onKeyDown={keyboard}>
    <div className="ap-tour-ring" aria-hidden="true" hidden />
    <section className="ap-tour-card">
      <div className="ap-tour-head">
        <div className="ap-tour-symbol"><Icon size={22} aria-hidden="true" /></div>
        <div className="ap-tour-caption">{step?.group || '4M Padel Admin'}</div>
        <button className="ap-tour-skip" type="button" onClick={() => onDismiss('skipped')}>Skip tour</button>
      </div>
      <div className="ap-tour-description" aria-live="polite" aria-atomic="true">
        <h2 id={title}>{step?.title || 'Welcome to Admin'}</h2>
        <p>{step?.text || 'Take a guided tour of your workspace or jump to a section below. You can replay the tour from the compass in the top bar.'}</p>
        {step && <div className="ap-tour-progress"><span>Step {index + 1} of {route.length}</span>
          <span aria-hidden="true"><span style={{ width: (index + 1) / route.length * 100 + '%' }} /></span>
        </div>}
      </div>
      <select className="ap-tour-jump" aria-label="Jump to a tour step" value={index}
        onChange={event => { const value = Number(event.target.value); if (value < 0) setPageOnly(false); setIndex(value); }}>
        <option value="-1">{step ? 'Tour overview' : 'Jump to a section…'}</option>
        {[...new Set(route.map(item => item.group))].map(group => <optgroup key={group} label={group}>
          {route.map((item, i) => item.group === group && <option key={item.selector} value={i}>{item.title}</option>)}
        </optgroup>)}
      </select>
      <div className="ap-tour-controls">
        {step ? <button type="button" className="ap-secondary" onClick={back}><ArrowLeft size={16} aria-hidden="true" /> Back</button>
          : local.length > 0 && <button type="button" className="ap-secondary" onClick={() => { setPageOnly(true); setIndex(0); }}>
            <MapPin size={16} aria-hidden="true" /> This page</button>}
        <button type="button" className="ap-primary ap-tour-next" onClick={next}>
          {last ? 'Finish' : step ? 'Next' : 'Start tour'}{last ? <Check size={16} aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
        </button>
      </div>
    </section>
  </dialog>;
}

export default function AdminTour({ userId, autoStart, workspaces, page, scopeCount, superAdmin, rehearsal }) {
  const launch = useRef(null);
  const [guide, setGuide] = useState(null);
  const key = '4m-admin-tour:v1:' + userId;
  const open = useCallback(() => {
    const root = launch.current.closest('.ap-root');
    const available = buildTour({ workspaces, page, scopeCount, superAdmin, rehearsal, find: selector => visible(root, selector) });
    setGuide({ ...available, root });
  }, [workspaces, page, scopeCount, superAdmin, rehearsal]);
  const started = useRef(false);
  useEffect(() => {
    if (!autoStart || started.current || seen(key) || document.querySelector('dialog[open], [aria-modal="true"]')) return;
    started.current = true;
    open();
  }, [key, autoStart, open]);
  function dismiss(reason) {
    dismissed.add(key);
    try { localStorage.setItem(key, reason); } catch { /* Keep the choice for this visit. */ }
    setGuide(null);
  }
  return <>
    <button ref={launch} type="button" className="ap-tour-launch" aria-haspopup="dialog" aria-label="Admin tour" title="Admin tour" onClick={open}>
      <Compass size={18} aria-hidden="true" /><span>Admin tour</span>
    </button>
    {guide && <Guide root={guide.root} guide={guide} refresh={open} onDismiss={dismiss} />}
  </>;
}
