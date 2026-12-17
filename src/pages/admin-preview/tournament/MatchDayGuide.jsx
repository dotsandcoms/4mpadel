import { useEffect, useRef } from 'react';
import { AlertCircle, CheckCircle2, Trophy } from 'lucide-react';
import HostGroupQualification from './HostGroupQualification';
import { GroupTieReview } from './GroupTieReview';

export default function MatchDayGuide({ step, data, client, act, busy, mode, changeMode, go, future, dialogOpen }) {
    const { kind, title, message, draw, division, opening, target } = step;
    const panel = useRef(null);
    const warning = kind === 'ties' || kind === 'blocked';
    const Icon = warning ? AlertCircle : kind === 'done' ? Trophy : CheckCircle2;
    const previous = useRef(kind);
    // Surface a handover even if the last score was entered far down the page.
    // Wait until the result dialog has closed, and leave an open review alone on polling.
    useEffect(() => {
        if (busy || dialogOpen || previous.current === kind) return;
        previous.current = kind;
        if (document.activeElement?.closest('dialog:not(.tm-control-screen),form')) return;
        panel.current?.focus({ preventScroll: true });
        panel.current?.scrollIntoView({ block: 'nearest' });
    }, [kind, busy, dialogOpen]);
    return <section ref={panel} className={'tm-panel tm-stack tm-day-guide is-' + kind} tabIndex={-1}
        aria-label={division.name + ' match day'}>
        <div className="tm-between">
            <div role="status" aria-atomic="true">
                <div className="tm-day-division"><Icon size={16} aria-hidden="true" />{division.name}</div>
                <h2>{title}</h2>
                <p>{message}</p>
            </div>
            {target && data.capabilities.includes(target) && <button type="button" className="tm-button primary"
                onClick={() => go(target, division.id)}>{target === 'schedule' ? 'Open schedule' : 'Open draw'}</button>}
            {kind === 'play' && mode !== 'live' && <button type="button" className="tm-button primary"
                onClick={() => changeMode('live')}>Open live courts</button>}
            {kind === 'finish' && mode !== 'results' && <button type="button" className="tm-button primary"
                onClick={() => changeMode('results')}>Review results</button>}
        </div>
        {kind === 'ties' && <GroupTieReview {...{ data, client, act, busy, draw }} />}
        {kind === 'review' && <HostGroupQualification {...{ data, client, act, busy, draw, opening, future }} />}
    </section>;
}
