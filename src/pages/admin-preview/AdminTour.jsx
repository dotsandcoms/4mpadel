import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Compass, MapPin } from 'lucide-react';
import { createPortal } from 'react-dom';
import { buildRecordTour, buildTour } from './adminTourSteps.js';
import './AdminTour.css';

const visited = new Set();
function seen(key) {
  if (visited.has(key)) return true;
  try { return Boolean(localStorage.getItem(key)); }
  catch { return false; }
}

function remember(key, reason) {
  if (!key) return;
  visited.add(key);
  try { localStorage.setItem(key, reason); } catch { /* Keep the choice for this visit. */ }
}

function visible(root, selector) {
  for (const node of root.querySelectorAll(selector)) {
    // The sidebar is expanded temporarily while highlighting its destinations.
    if (node.matches('[data-tour-page], .ap-logout')) return node;
    if (node.matches('select.ap-select-native') || node.closest('[hidden], [inert], .cw-description, .pp-prose')) continue;
    const box = node.getBoundingClientRect();
    if (box.width && box.height && getComputedStyle(node).visibility === 'visible') return node;
  }
  return null;
}

// A tab strip, table and drawer can each have their own scroll position.
function reveal(target, root, saved) {
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    const horizontal = parent.scrollWidth > parent.clientWidth && /auto|scroll/.test(style.overflowX);
    const vertical = parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(style.overflowY);
    if (horizontal || vertical) {
      if (!saved.has(parent)) saved.set(parent, [parent.scrollLeft, parent.scrollTop]);
      const bounds = parent.getBoundingClientRect();
      const box = target.getBoundingClientRect();
      if (horizontal && (box.left < bounds.left || box.right > bounds.right)) {
        parent.scrollLeft += box.left - bounds.left - Math.max(0, (bounds.width - box.width) / 2);
      }
      if (vertical && (box.top < bounds.top || box.bottom > bounds.bottom)) {
        parent.scrollTop += box.top - bounds.top - Math.max(0, (bounds.height - box.height) / 2);
      }
    }
    if (parent === root) break;
  }
}

// Use the browser's modal top layer, with a transparent window cut out over
// the real control. The entire workspace stays inert, including that control.
function positionGuide(dialog, root, step, saved) {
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
    if (!root.matches('.ap-root') || target.closest('#admin-preview-content')) reveal(target, root, saved);
    if (root.matches('.ap-root') && target.closest('#admin-preview-content')) {
      const fixed = root.querySelector('.ap-topbar')?.offsetHeight || 0;
      const bounds = target.getBoundingClientRect();
      if (bounds.top < fixed + margin || bounds.bottom > h - margin || (Math.max(bounds.top, h - bounds.bottom) < card.offsetHeight + gap + margin + 4)) {
        window.scrollBy({ top: bounds.top - fixed - 18, behavior: 'instant' });
      }
    }
    const box = target.getBoundingClientRect();
    const x = Math.max(4, box.left - 4);
    const y = Math.max(4, box.top - 4);
    const right = Math.min(w - 4, box.right + 4);
    // Limit the spotlight on tall panels so the instructions remain usable.
    const bottom = Math.min(h - 4, box.bottom + 4, y + Math.max(48, h * .35));
    Object.assign(ring.style, { left: x + 'px', top: y + 'px', width: (right - x) + 'px', height: (bottom - y) + 'px' });
    if (right <= x || bottom <= y) {
      ring.hidden = true;
    } else if (right + gap + width + margin <= w || x - gap - width >= margin) {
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

function routeFor({ steps, local }, location, moduleTour) {
  if (location.section) return local.filter(item => item.group === location.section);
  if (location.tab) {
    const start = local.findIndex(item => item.selector === location.tab);
    if (start >= 0) {
      const selected = local[start];
      return [selected, ...local.slice(start + 1).filter(item => item.bar !== selected.bar && !item.destination)];
    }
  }
  return moduleTour || location.page ? local : steps;
}

function Guide({ root, read, onDismiss, onOpenPage, page, record, moduleTour, startPage, startOnTab }) {
  const dialogRef = useRef(null);
  const saved = useRef(new Map());
  const title = useId();
  const [guide, setGuide] = useState(() => read(root));
  const [selection, setLocation] = useState(startPage ? { page: true, startOnTab } : {});
  const { local, label } = guide;
  // A link to a specific view can land before its tab strip has loaded.
  const location = selection.startOnTab ? { ...selection, tab: local.find(item => item.active)?.selector } : selection;
  const route = routeFor(guide, location, moduleTour);
  const welcome = !location.selector && !location.page;
  const moduleWelcome = moduleTour && welcome;
  const index = welcome ? -1 : Math.max(0, route.findIndex(item => item.selector === location.selector));
  const step = route[index];
  const Icon = step?.icon || Compass;
  const last = !route.length || (!welcome && index >= route.length - 1);
  const groups = [...new Set(local.map(item => item.group))];

  // Preserve the current control by identity as tabs and lazy sections change.
  useLayoutEffect(() => {
    const content = record ? root : root.querySelector('#admin-preview-content');
    let frame;
    const refresh = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = read(root);
        setGuide(current => current.steps.length === next.steps.length &&
          current.steps.every((item, i) => item.selector === next.steps[i].selector &&
            item.active === next.steps[i].active && item.disabled === next.steps[i].disabled && item.text === next.steps[i].text) ? current : next);
      });
    };
    const observer = new MutationObserver(refresh);
    observer.observe(content, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['open', 'hidden', 'aria-current', 'aria-pressed', 'aria-selected', 'aria-disabled', 'disabled'] });
    window.addEventListener('resize', refresh);
    refresh();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', refresh);
    };
  }, [read, record, root]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const nav = root.querySelector('.ap-sidebar-nav');
    const navTop = nav?.scrollTop;
    const positions = saved.current;
    const scroll = window.scrollY;
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      root.removeAttribute('data-tour-nav');
      dialog.close();
      if (nav) nav.scrollTop = navTop;
      for (const [node, [left, top]] of positions) node.scrollTo({ left, top, behavior: 'instant' });
      window.scrollTo({ top: scroll, behavior: 'instant' });
      const restore = previous === document.body ? root.querySelector('.ap-tour-launch') : previous;
      restore?.focus({ preventScroll: true });
    };
  }, [root]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const position = () => positionGuide(dialog, root, step, saved.current);
    const observer = new ResizeObserver(position);
    observer.observe(dialog);
    observer.observe(dialog.querySelector('.ap-tour-card'));
    const target = step && visible(root, step.selector);
    if (target) observer.observe(target);
    observer.observe(record ? root : root.querySelector('#admin-preview-content'));
    position();
    dialog.querySelector('.ap-tour-card').scrollTop = 0;
    if (document.activeElement !== dialog.querySelector('.ap-tour-jump')) {
      dialog.querySelector('.ap-tour-next').focus({ preventScroll: true });
    }
    return () => observer.disconnect();
  }, [root, step, record, location.tab]);

  const jump = i => setLocation(i < 0 ? {} : { ...location, selector: route[i].selector });
  const jumpToChoice = value => {
    if (value.startsWith('section:')) setLocation({ page: true, section: value.slice('section:'.length) });
    else jump(Number(value));
  };
  const next = () => last ? onDismiss('finished') : jump(index + 1);
  const back = () => {
    if (index === 0 && location.tab && step?.selector === location.tab) setLocation({ page: true, selector: location.tab });
    else jump(index - 1);
  };
  function exploreTab() {
    // Only an explicit request on an opted-in tab may change the view.
    // Next, Back and the step selector never invoke workspace actions.
    const target = visible(root, step.selector);
    if (!target?.matches('button[data-tour-tab]:enabled, a[data-tour-tab][href]') ||
        (target.form && target.type !== 'button') || target.hasAttribute('download') ||
        target.getAttribute('aria-disabled') === 'true') return;
    if (!step.active) target.click();
    setLocation({ page: true, tab: step.selector });
  }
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
    if (event.key === 'ArrowLeft' && !welcome) back();
  };
  return <dialog ref={dialogRef} className="ap-tour" aria-labelledby={title}
    onClick={event => event.stopPropagation()} onCancel={event => { event.stopPropagation(); event.preventDefault(); onDismiss('skipped'); }} onKeyDown={keyboard}>
    <div className="ap-tour-ring" aria-hidden="true" hidden />
    <section className={moduleWelcome ? 'ap-tour-card ap-tour-intro' : 'ap-tour-card'}>
      <div className="ap-tour-head">
        <div className="ap-tour-symbol"><Icon size={22} aria-hidden="true" /></div>
        <div className="ap-tour-caption">{step?.group || (record || !welcome ? label : '4M Padel Admin')}</div>
        <button className="ap-tour-skip" type="button" onClick={() => onDismiss('skipped')}>{record ? 'Close tour' : 'Skip tour'}</button>
      </div>
      <div className="ap-tour-description" aria-live="polite" aria-atomic="true">
        <h2 id={title}>{step?.title || (record || moduleTour || !welcome ? label : 'Welcome to Admin')}</h2>
        {moduleWelcome ? <>
          <p>{guide.intro}</p>
          <p>To replay, select the compass in the top bar and choose <strong>This page</strong>.</p>
        </> : <p>{step?.text || (welcome
          ? record ? 'Explore the sections in this record. You can close the guide at any time.'
            : 'Choose a section on this page or start the workspace tour. Use the compass to get help on any page.'
          : 'The guide will update as controls become available. Return to the overview or close the tour at any time.')}</p>}
        {step && <div className="ap-tour-progress"><span>Step {index + 1} of {route.length}</span>
          <span aria-hidden="true"><span style={{ width: (index + 1) / route.length * 100 + '%' }} /></span>
        </div>}
      </div>
      {welcome && !moduleTour && local.length > 0 && <div className="ap-tour-page">
        <div className="ap-tour-page-title"><MapPin size={16} aria-hidden="true" />{label}</div>
        <div className="ap-tour-sections" role="group" aria-label="Tour one section">
          {groups.map(section => <button type="button" key={section}
            onClick={() => setLocation({ page: true, section })}>{section}<ArrowRight size={14} aria-hidden="true" /></button>)}
        </div>
      </div>}
      {step?.destination && onOpenPage && <button type="button" className="ap-tour-explore"
        onClick={() => step.destination === page ? setLocation({ page: true }) : onOpenPage(step.destination, step.payload)}>
        {step.destination === page ? 'Tour this page' : 'Open page and tour'} <ArrowRight size={16} aria-hidden="true" />
      </button>}
      {step?.bar && !step.disabled && step.selector !== location.tab && <button type="button" className="ap-tour-explore" onClick={exploreTab}>
        {step.active ? 'Tour this tab' : 'Open tab and tour'} <ArrowRight size={16} aria-hidden="true" />
      </button>}
      <select className="ap-tour-jump" aria-label={moduleWelcome ? 'Jump to a section or step' : 'Jump to a tour step'}
        value={step ? index : -1} onChange={event => jumpToChoice(event.target.value)}>
        <option value="-1">{moduleWelcome ? 'Jump to a section or step…' : welcome ? 'Jump to a step…' : 'Tour overview'}</option>
        {moduleWelcome && <optgroup label="Tour one section">
          {groups.map(section => <option key={section} value={'section:' + section}>{section}</option>)}
        </optgroup>}
        {[...new Set(route.map(item => item.group))].map(group => <optgroup key={group} label={group}>
          {route.map((item, i) => item.group === group && <option key={item.selector} value={i}>{item.title}</option>)}
        </optgroup>)}
      </select>
      <div className="ap-tour-controls">
        {!welcome ? <button type="button" className="ap-secondary" onClick={back}><ArrowLeft size={16} aria-hidden="true" /> Back</button>
          : local.length > 0 && !record && !moduleTour && <button type="button" className="ap-secondary" onClick={() => setLocation({ page: true })}>
            <MapPin size={16} aria-hidden="true" /> This page</button>}
        <button type="button" className="ap-primary ap-tour-next" onClick={next}>
          {last ? 'Finish' : step ? 'Next' : 'Start tour'}{last ? <Check size={16} aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
        </button>
      </div>
    </section>
  </dialog>;
}

export function RecordTour({ name }) {
  const [root, setRoot] = useState(null);
  const read = useCallback(container => buildRecordTour(name, selector => visible(container, selector)), [name]);
  return <>
    <button type="button" className="ap-tour-record" title="Tour this record" aria-haspopup="dialog"
      aria-label={'Tour ' + name} onClick={event => setRoot(event.currentTarget.closest('dialog, [role="dialog"]'))}>
      <Compass size={18} aria-hidden="true" />
    </button>
    {root && createPortal(<Guide root={root} read={read} record startPage onDismiss={() => setRoot(null)} />, root.closest('.ap-root') || document.body)}
  </>;
}

export default function AdminTour({ userId, autoStart, workspaces, page, scopeCount, superAdmin, rehearsal, go, requestRef }) {
  const launch = useRef(null);
  const [session, setSession] = useState(null);
  // Only sidebar destinations get a first visit. Details and tabs have their own manual guides.
  const isModule = workspaces.some(group => group.items.some(item => item.page === page));
  const key = isModule ? '4m-admin-tour:v2:' + userId + ':' + page : null;
  const read = useCallback(root => buildTour({ workspaces, page, scopeCount, superAdmin, rehearsal,
    find: selector => visible(root, selector) }),
  [workspaces, page, scopeCount, superAdmin, rehearsal]);
  const started = useRef(false);
  const open = useCallback(options => {
    started.current = true;
    if (key && !seen(key)) remember(key, 'opened');
    setSession({ root: launch.current.closest('.ap-root'), ...options });
  }, [key]);
  useEffect(() => {
    const requested = requestRef?.current;
    if (requestRef) requestRef.current = null;
    if (started.current || document.querySelector('dialog[open], [aria-modal="true"]')) return;
    if (requested?.page === page && requested.userId === userId) {
      open({ startPage: true, startOnTab: requested.startOnTab });
      return;
    }
    if (!autoStart || !key || seen(key)) return;

    // Lazy modules may still be showing the loading placeholder.
    const root = launch.current.closest('.ap-root');
    const observer = new MutationObserver(offerTour);
    function offerTour() {
      if (started.current || seen(key) || document.querySelector('dialog[open], [aria-modal="true"]')) {
        observer.disconnect();
      } else if (read(root).local.length) {
        observer.disconnect();
        open({ moduleTour: true });
      }
    }
    observer.observe(root.querySelector('#admin-preview-content'), { childList: true, subtree: true });
    offerTour();
    return () => observer.disconnect();
  }, [key, autoStart, requestRef, page, userId, read, open]);
  function dismiss(reason) {
    remember(key, reason);
    setSession(null);
  }
  function openPage(destination, payload) {
    if (!workspaces.some(group => group.items.some(item => item.page === destination))) return;
    requestRef.current = { userId, page: destination, startOnTab: Boolean(payload?.view) };
    go(destination, payload);
  }
  return <>
    <button ref={launch} type="button" className="ap-tour-launch" aria-haspopup="dialog" aria-label="Admin tour" title="Admin tour" onClick={() => open()}>
      <Compass size={18} aria-hidden="true" /><span>Admin tour</span>
    </button>
    {session && <Guide {...session} page={page} read={read} onOpenPage={go && requestRef && openPage} onDismiss={dismiss} />}
  </>;
}
