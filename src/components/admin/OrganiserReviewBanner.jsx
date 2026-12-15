import { Clock3 } from 'lucide-react';
import './OrganiserReviewBanner.css';

export function OrganiserApprovalHint({ needsReview }) {
    return <p className="organiser-approval-hint">
        {needsReview ? '4M approval required. The event stays hidden until approved.'
            : 'Unranked, Bronze and Silver events are automatically approved. Higher tiers need 4M approval.'}
    </p>;
}

export default function OrganiserReviewBanner({ events }) {
    if (!events.length) return null;
    const multiple = events.length > 1;
    const names = events.slice(0, 3).map(event => event.event_name).join(', ');
    return <div className="organiser-review-banner" role="status" aria-live="polite">
        <Clock3 size={20} aria-hidden="true" />
        <div>
            <strong>{multiple ? events.length + ' events under review by 4M' : 'Under review by 4M'}</strong>
            <span>{names}{events.length > 3 && ' and ' + (events.length - 3) + ' more'}</span>
            <span>{multiple ? 'These events will stay hidden until 4M approves them.' : 'This event will stay hidden until 4M approves it.'}</span>
        </div>
    </div>;
}
