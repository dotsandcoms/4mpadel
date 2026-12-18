import { useEffect, useRef } from 'react';
import { ChevronDown } from 'lucide-react';

export function Menu({ title, children, className }) {
  const menu = useRef(null);
  useEffect(() => {
    function outside(event) {
      if (menu.current?.open && !menu.current.contains(event.target)) menu.current.open = false;
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  return <details ref={menu} className={className} onKeyDown={e => {
    if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary').focus(); }
  }} onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
    <summary>{title}<ChevronDown size={14} /></summary>
    <div>{children}</div>
  </details>;
}

export function TierFilter({ selected, update, options }) {
  return <Menu className="em-menu em-tiers" title={<>Event tier · {selected.length || 'All'}</>}>
    <label><input type="checkbox" checked={!selected.length} onChange={() => update([])} />All tiers</label>
    {options.map(tier => <label key={tier}><input type="checkbox" value={tier} checked={selected.includes(tier)}
      onChange={e => update(e.target.checked ? [...selected, tier] : selected.filter(t => t !== tier))} />{tier}</label>)}
  </Menu>;
}
