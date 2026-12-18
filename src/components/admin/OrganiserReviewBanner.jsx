import { Clock3 } from 'lucide-react';
import './OrganiserReviewBanner.css';

export function OrganiserApprovalHint({ needsReview, sapa }) {
    if (sapa) return <p className="organiser-approval-hint">Choose a category for each division. SAPA approval is required before listing.</p>;
    return <p className="organiser-approval-hint">
        {needsReview ? 'SAPA review required. The event stays hidden until approved.'
            : 'Submit Bronze and Silver tournaments for SAPA review. SAPA creates Gold, Super Gold and Major tournaments.'}
    </p>;
}

export default function OrganiserReviewBanner({ events }) {
    if (!events.length) return null;
    const multiple = events.length > 1;
    const names = events.slice(0, 3).map(event => event.event_name).join(', ');
    return <div className="organiser-review-banner" role="status" aria-live="polite">
        <Clock3 size={20} aria-hidden="true" />
        <div>
            <strong>{multiple ? events.length + ' events under review by SAPA' : 'Under review by SAPA'}</strong>
            <span>{names}{events.length > 3 && ' and ' + (events.length - 3) + ' more'}</span>
            <span>{multiple ? 'These events will stay hidden until SAPA approves them.' : 'This event will stay hidden until SAPA approves it.'}</span>
        </div>
    </div>;
}
