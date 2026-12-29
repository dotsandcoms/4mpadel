import React, { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import './SearchableDropdown.css';

// Keep the real select as the form/validation/event authority. Uncontrolled
// multiple selects and explicit listboxes retain their native presentation.
const SearchableDropdown = forwardRef(function SearchableDropdown({ searchable = true, ...props }, ref) {
  if (!searchable || (props.multiple && !Array.isArray(props.value)) || Number(props.size) > 1) return <select {...props} ref={ref}/>;
  return <Dropdown {...props} nativeRef={ref}/>;
});

function Dropdown({ children, className = '', style, nativeRef, onChange, onInvalid, onFocus, onBlur, onKeyDown, onClick, autoFocus, remoteSearch, ...props }) {
  const select = useRef(null), trigger = useRef(null), popup = useRef(null), search = useRef(null), wrapper = useRef(null);
  const uid = useId(), listId = `${uid}-options`, errorId = `${uid}-error`;
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [active, setActive] = useState(-1);
  const [options, setOptions] = useState([]), [selected, setSelected] = useState(''), [label, setLabel] = useState('');
  const [validation, setValidation] = useState('');
  const values = props.multiple ? props.value.map(String) : [String(props.value ?? selected)];
  const isSelected = option => values.includes(option.value);
  const shown = remoteSearch?.loading ? [] : options.filter(option => !option.hidden && (
    remoteSearch || `${option.label} ${option.group}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())
  ));
  const enabled = shown.filter(option => !option.disabled);
  const activeIndex = remoteSearch && !enabled.some(option => option.index === active)
    ? (enabled[0]?.index ?? -1) : active;
  const chosen = options.find(isSelected);
  const summary = values.length > 1 ? `${values.length} selected` : chosen?.label;
  const name = props['aria-label'] || label || props.title || props.name || 'Select an option';
  useImperativeHandle(nativeRef, () => select.current, []);

  // DOM options preserve native text/value defaults, optgroup disabling and
  // fragments without inventing a second parser for React children.
  useLayoutEffect(() => {
    const node = select.current;
    const next = [...node.options].map((option, index) => ({ value: option.value, label: option.label || option.textContent, index, group: option.parentElement.tagName === 'OPTGROUP' ? option.parentElement.label : '', disabled: option.disabled || (option.parentElement.tagName === 'OPTGROUP' && option.parentElement.disabled), hidden: option.hidden || option.parentElement.hidden }));
    setOptions(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
    setSelected(current => current === node.value ? current : node.value);
    const labels = [...(node.labels || [])];
    if (!labels.length) {
      let sibling = wrapper.current?.previousElementSibling;
      while (sibling && sibling.tagName !== 'LABEL') sibling = sibling.previousElementSibling;
      if (sibling) labels.push(sibling);
    }
    const text = labels.map(element => { const copy = element.cloneNode(true); copy.querySelectorAll('.ap-searchable-select,select,input,button,textarea').forEach(child => child.remove()); return copy.textContent.trim(); }).filter(Boolean).join(' ');
    setLabel(current => current === text ? current : text);
  }, [children, props.id, props.value]);

  useEffect(() => {
    const node = select.current;
    const reset = () => { setOpen(false); setValidation(''); setTimeout(() => { if (select.current) setSelected(select.current.value); }, 0); };
    node.form?.addEventListener('reset', reset);
    if (autoFocus) trigger.current?.focus();
    return () => node.form?.removeEventListener('reset', reset);
  }, [autoFocus]);

  const close = (restore = true) => { setOpen(false); setQuery(''); if (restore) trigger.current?.focus(); };
  const show = last => {
    if (select.current?.matches(':disabled')) return;
    setQuery('');
    remoteSearch?.onQueryChange?.('');
    const available = options.filter(option => !option.hidden && !option.disabled);
    const selectedOption = available.find(isSelected);
    setActive((last ? available.at(-1) : selectedOption || available[0])?.index ?? -1);
    setOpen(true);
  };
  const choose = option => {
    if (!option || option.disabled || select.current.matches(':disabled')) return;
    if (props.multiple) {
      const item = select.current.options[option.index];
      item.selected = !item.selected;
      setQuery('');
      setActive(option.index);
      search.current?.focus();
    } else {
      select.current.value = option.value;
    }
    select.current.dispatchEvent(new Event('change', { bubbles: true }));
    if (!props.multiple) close();
  };
  const changeQuery = event => {
    const value = event.target.value;
    setQuery(value);
    if (remoteSearch) {
      remoteSearch.onQueryChange?.(value);
      setActive(-1);
    } else {
      setActive(options.find(option => !option.hidden && !option.disabled
        && `${option.label} ${option.group}`.toLocaleLowerCase().includes(value.toLocaleLowerCase()))?.index ?? -1);
    }
  };
  useLayoutEffect(() => {
    if (!open) { if (popup.current?.hidePopover && popup.current.matches(':popover-open')) popup.current.hidePopover(); return; }
    const panel = popup.current;
    const position = () => {
      const rect = trigger.current.getBoundingClientRect(), viewport = window.visualViewport;
      const width = viewport?.width || window.innerWidth, height = viewport?.height || window.innerHeight;
      const panelWidth = Math.min(Math.max(rect.width, 240), width - 16);
      const below = height - rect.bottom - 12, above = rect.top - 12;
      const limit = Math.min(360, Math.max(120, below >= 200 || below >= above ? below : above));
      panel.style.width = `${panelWidth}px`; panel.style.maxHeight = `${limit}px`;
      panel.style.left = `${Math.max(8, Math.min(rect.left, width - panelWidth - 8))}px`;
      panel.style.top = `${below >= 200 || below >= above ? rect.bottom + 4 : Math.max(8, rect.top - Math.min(panel.scrollHeight, limit) - 4)}px`;
    };
    if (panel.showPopover && !panel.matches(':popover-open')) panel.showPopover();
    position(); search.current?.focus();
    const outside = event => { if (!wrapper.current?.contains(event.target)) close(false); };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', position); window.addEventListener('scroll', position, true);
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, [open]);
  useEffect(() => { if (open) popup.current?.querySelector(`[data-option-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' }); }, [activeIndex, open]);
  if (props.disabled && open) setOpen(false);

  const navigate = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === 'Tab') {
      // Tab between search and Done before leaving a multi-select.
      const fromSearch = event.target === search.current;
      if (props.multiple && (fromSearch ? !event.shiftKey : event.shiftKey)) return;
      close();
    } else if (event.target !== search.current) return;
    else if (event.key === 'Enter') { event.preventDefault(); choose(enabled.find(option => option.index === activeIndex)); }
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const index = enabled.findIndex(option => option.index === activeIndex);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : event.key === 'ArrowDown' ? (index + 1) % enabled.length : (index - 1 + enabled.length) % enabled.length;
      setActive(enabled[next]?.index ?? -1);
    }
  };
  return <span className="ap-searchable-select" ref={wrapper} hidden={props.hidden}>
    <select {...props} ref={select} className="ap-select-native" tabIndex={-1} aria-hidden="true" onChange={event => { setSelected(event.target.value); setValidation(''); onChange?.(event); }} onFocus={() => trigger.current?.focus()} onInvalid={event => { onInvalid?.(event); event.preventDefault(); setValidation(event.currentTarget.validationMessage); trigger.current?.focus(); }}>{children}</select>
    <button ref={trigger} type="button" className={`ap-select-trigger ${className}`} style={style} disabled={props.disabled} tabIndex={props.tabIndex} title={props.title} onFocus={onFocus} onBlur={onBlur} aria-label={name} aria-labelledby={props['aria-labelledby']} aria-describedby={[props['aria-describedby'], validation ? errorId : ''].filter(Boolean).join(' ') || undefined} aria-invalid={validation ? true : props['aria-invalid']} aria-required={props.required || undefined} aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} onClick={event => { onClick?.(event); if (event.defaultPrevented) return; event.preventDefault(); open ? close() : show(false); }} onKeyDown={event => { onKeyDown?.(event); if (event.defaultPrevented) return; if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); show(event.key === 'ArrowUp'); } }}>
      <span>{summary || props.placeholder || 'Select an option'}</span><ChevronDown className="ap-select-chevron" size={16} strokeWidth={1.8} aria-hidden="true" />
    </button>
    <div ref={popup} popover="auto" className={`ap-select-popover${open ? ' is-open' : ''}`} onToggle={event => { if (event.newState === 'closed') setOpen(false); }} onClick={event => event.stopPropagation()} onKeyDown={navigate}>
      <div className="ap-select-search"><input ref={search} type="search" role="combobox" aria-label={`Search ${name}`} aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={activeIndex >= 0 && shown.some(option => option.index === activeIndex) ? `${uid}-option-${activeIndex}` : undefined} value={query} placeholder={remoteSearch?.placeholder || 'Search options…'} maxLength={remoteSearch?.maxLength} autoComplete="off" onChange={changeQuery}/></div>
      <div id={listId} role="listbox" aria-multiselectable={props.multiple || undefined} aria-label={name} aria-busy={remoteSearch?.loading} className="ap-select-options">{shown.map((option, index) => <React.Fragment key={option.index}>{option.group && (index === 0 || shown[index - 1].group !== option.group) && <div className="ap-select-group" aria-hidden="true">{option.group}</div>}<div id={`${uid}-option-${option.index}`} role="option" aria-selected={isSelected(option)} aria-disabled={option.disabled || undefined} aria-label={option.group ? `${option.group}: ${option.label}` : undefined} data-option-index={option.index} className={`ap-select-option${activeIndex === option.index ? ' is-active' : ''}`} onPointerMove={() => { if (!option.disabled) setActive(option.index); }} onPointerDown={event => event.preventDefault()} onClick={event => { event.preventDefault(); choose(option); }}><span>{option.label || 'None'}</span>{(props.multiple || isSelected(option)) && <span aria-hidden="true" className={props.multiple ? 'ap-select-check' : undefined}>{isSelected(option) ? '✓' : ''}</span>}</div></React.Fragment>)}</div>
      {!shown.length && <p className="ap-select-empty" role="status">{remoteSearch?.message || 'No matching options'}</p>}
      {props.multiple && <div className="ap-select-footer">
        <span aria-live="polite">{values.length} selected</span>
        <button type="button" onClick={() => close()}>Done</button>
      </div>}
    </div>
    {validation && <span id={errorId} className="ap-select-error" role="alert">{validation}</span>}
  </span>;
}

export default SearchableDropdown;
