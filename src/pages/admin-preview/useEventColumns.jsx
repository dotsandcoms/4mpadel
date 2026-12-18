import { useState } from 'react';
import { ArrowUp, ArrowDown, Columns3 } from 'lucide-react';
import { Menu } from './EventTableControls.jsx';

export function useEventColumns(labels) {
  const [custom, setCustom] = useState(null);
  const [hidden, setHidden] = useState([]);
  const order = custom ? [...custom.filter(label => labels.includes(label)), ...labels.filter(label => !custom.includes(label))] : labels;
  const visible = order.filter(label => !hidden.includes(label));
  function move(index, offset) {
    const next = [...order];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    setCustom(next);
  }
  return {
    arrange: values => visible.map(label => values[labels.indexOf(label)]),
    menu: resetSort => <Menu className="em-menu em-columns" title={<><Columns3 size={16} />Columns</>}>
      <strong>Manage columns</strong>
      {order.map((label,i) => <span key={label} className="em-column-choice">
        <label><input type="checkbox" checked={visible.includes(label)} disabled={visible.length === 1 && visible[0] === label}
          onChange={e => {
            resetSort();
            setHidden(e.target.checked ? hidden.filter(value => value !== label) : [...hidden, label]);
          }} />{label}</label>
        <button type="button" disabled={!i} aria-label={'Move ' + label + ' up'} onClick={() => { resetSort(); move(i,-1); }}><ArrowUp size={15} /></button>
        <button type="button" disabled={i === order.length - 1} aria-label={'Move ' + label + ' down'} onClick={() => { resetSort(); move(i,1); }}><ArrowDown size={15} /></button>
      </span>)}
      <button type="button" className="ap-text-button" onClick={() => { resetSort(); setHidden([]); setCustom(null); }}>Reset to default</button>
    </Menu>,
  };
}
