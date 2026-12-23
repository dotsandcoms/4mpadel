import { useTableSort } from './useTableSort.jsx';
import { useState } from 'react';
import { Building2, ChevronDown, Globe2, Mail, Phone, ShieldCheck, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SAPA_LICENSE_TIERS } from '../../components/admin/eventSapaTier.js';
import { sapaHostAgreementPath } from './sapaHostAgreementNavigation.js';

const eventDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
const labelStatus = value => value[0].toUpperCase() + value.slice(1).replace(/_/g, ' ');
const statusTone = value => ['approved', 'published'].includes(value) ? 'positive'
    : value === 'rejected' ? 'danger' : ['pending', 'draft'].includes(value) ? 'warning' : 'neutral';

export function EntityProfileHeader({ kind, row, creating, busy, onClose, media }) {
    const federation = kind === 'federations';
    const Icon = federation ? ShieldCheck : Building2;
    const logo = !creating && media(row.logo_url);
    return <header className="of-profile-header">
        <span className="of-profile-mark" aria-hidden="true">{logo
            ? <img src={logo} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} /> : null}
        <Icon size={24} /></span>
        <div className="of-profile-heading">
            <p>{federation ? 'Federation' : 'Organisation'} profile</p>
            <div className="of-profile-title-line">
                <h2 id="of-profile-title">{creating ? 'Create federation' : row.name}</h2>
                {!creating && <ProfileStatus value={row.status} />}
                {!creating && federation && row.verified && <span className="ap-status ap-status--positive"><ShieldCheck size={13} aria-hidden="true" /> Verified</span>}
            </div>
        </div>
        <button type="button" className="of-profile-close" disabled={busy} onClick={onClose} aria-label="Close profile"><X size={21} aria-hidden="true" /></button>
    </header>;
}

export function ProfileStatus({ value, fallback = 'Status pending' }) {
    return <span className={`ap-status ap-status--${statusTone(value)}`}>{value ? labelStatus(value) : fallback}</span>;
}

export function ProfileSummary({ icon: Icon, children, count, pending = false }) {
    return <summary>
        <Icon size={18} aria-hidden="true" />
        <span>{children}</span>
        {count != null && <span className={`of-profile-count${pending ? ' is-pending' : ''}`}>{count}</span>}
        <ChevronDown size={17} aria-hidden="true" />
    </summary>;
}

const agreementStatuses = {
    draft: ['Host agreement draft', 'neutral'],
    pending: ['Awaiting host acceptance', 'warning'],
    accepted: ['Host agreement accepted', 'positive'],
    declined: ['Host agreement declined', 'danger'],
};

function EventHostAgreement({ event, organisationId, canReview }) {
    if (!organisationId) return null;
    const agreement = event.sapa_rules_status;
    const cancelled = event.cancelled_at || event.event_status === 'cancelled';
    if (cancelled && !['accepted', 'declined'].includes(agreement)) return null;
    const eligible = event.is_manual && !event.is_league && !event.is_weekly
        && SAPA_LICENSE_TIERS.has(event.sapa_status);
    const status = agreementStatuses[agreement]
        || (eligible && ['approved', 'draft'].includes(event.sanction_status)
            ? ['No host agreement recorded', 'neutral'] : null);
    if (!status) return null;
    const [label, tone] = status;
    return <div className="of-event-agreement">
        <span className={`ap-status ap-status--${tone}`}>{label}</span>
        {agreement === 'pending' && event.sapa_review_key && canReview?.(event.id) && <Link className="ap-text-button"
            to={sapaHostAgreementPath(event.id, organisationId)} aria-label={`Review host agreement for ${event.event_name || `event #${event.id}`}`}>
            Review host agreement
        </Link>}
    </div>;
}

export function LinkedRecords({ events, organisations, hostOrganisationId, canReviewHostAgreement }) {
    const table = useTableSort([
      ['Event', row => row.event_name || `Event #${row.id}`], ['Start date', row => Date.parse(row.start_date)],
      ['Sanction status', row => row.federation_sanction_status || row.sanction_status],
    ], { grid: true });
    const [showAll, setShowAll] = useState(false);
    const previewSize = 3;
    return <>
        {organisations && <section className="of-linked-group">
            <h4>Organisations ({organisations.length})</h4>
            <ul>{organisations.map(item => <li key={item.id}>
                <strong>{item.name}</strong><ProfileStatus value={item.status} fallback="Status not recorded" />
            </li>)}</ul>
        </section>}
        <section className="of-linked-group" aria-label="Linked events">
            {!events.length ? <p>No events linked yet.</p> : <>
                <div className="of-event-columns">{table.headers}</div>
                <ul>{table.order(events).slice(0, showAll ? events.length : previewSize).map(item => {
                    const date = item.start_date && new Date(item.start_date);
                    return <li className="of-event-row" key={item.id}>
                        <div className="of-event-name">
                            <strong>{item.event_name || `Event #${item.id}`}</strong>
                            <EventHostAgreement event={item} organisationId={hostOrganisationId} canReview={canReviewHostAgreement} />
                        </div>
                        {date && Number.isFinite(date.getTime()) ? <time dateTime={item.start_date}>{eventDate.format(date)}</time>
                            : <span>Date not recorded</span>}
                        <div className="of-event-status">
                            <span className="ap-visually-hidden">Sanction status</span>
                            <ProfileStatus value={item.federation_sanction_status || item.sanction_status} fallback="Status not recorded" />
                            {item.pending_changes_status === 'pending' && <span className="ap-status ap-status--warning">Amendment pending</span>}
                        </div>
                    </li>;
                })}</ul>
                {events.length > previewSize && <button type="button" className="of-event-more" aria-expanded={showAll}
                    onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer events' : `Show all ${events.length} events`}
                    <ChevronDown size={15} aria-hidden="true" /></button>}
            </>}
        </section>
    </>;
}

function Facts({ title, facts }) {
    const visible = facts.filter(([, value]) => value != null && value !== '');
    return <section className="of-profile-facts" aria-label={title}>
        <h3>{title}</h3>
        {visible.length ? <dl>{visible.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
            : <p>No details recorded.</p>}
    </section>;
}

function ContactValue({ icon, href, children }) {
    return href ? <a href={href} className="of-profile-contact" target={href.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer">
        {icon}<span>{children}</span></a> : children;
}

export default function EntityProfileOverview({ kind, row, media, actions, readOnly }) {
    const federation = kind === 'federations';
    const website = media(row.website_url);
    const phone = row.contact_phone?.replace(/[^+\d]/g, '');
    const whatsapp = row.whatsapp_number?.replace(/\D/g, '');
    return <section className="of-profile-overview" aria-label="Overview">
        {readOnly && <span className="ap-status ap-status--neutral">Read-only profile</span>}
        {actions}
        {row.about?.trim() && <p className="of-profile-about">{row.about}</p>}
        <div className="of-profile-fact-grid">
            <Facts title={federation ? 'Federation details' : 'Organisation details'} facts={[
                ['Short name', row.short_name && row.short_name !== row.name ? row.short_name : null],
                ...(federation ? [['Governing body', row.is_national_governing_body ? 'National governing body' : null],
                    ['Personnel', Array.isArray(row.personnel) && row.personnel.length ? row.personnel.length : null],
                    ['Committees', Array.isArray(row.committees) && row.committees.length ? row.committees.length : null]]
                    : [['Organisation type', row.org_type], ['Coverage area', row.coverage], ['Year established', row.year_established],
                        ['Club relationship', row.linked_status], ['Linked club', row.linked_club_name], ['SAPA sanction intent', row.sapa_intent]]),
            ]} />
            <Facts title="Contact" facts={[
                ['Email', row.contact_email ? <ContactValue icon={<Mail size={15} aria-hidden="true" />} href={`mailto:${encodeURIComponent(row.contact_email)}`}>{row.contact_email}</ContactValue> : null],
                ['Phone', row.contact_phone ? <ContactValue icon={<Phone size={15} aria-hidden="true" />} href={phone ? `tel:${phone}` : undefined}>{row.contact_phone}</ContactValue> : null],
                ['WhatsApp', row.whatsapp_number ? <ContactValue icon={<Phone size={15} aria-hidden="true" />} href={whatsapp && row.whatsapp_number.trim().startsWith('+') ? `https://wa.me/${whatsapp}` : undefined}>{row.whatsapp_number}</ContactValue> : null],
                ['Website', website ? <ContactValue icon={<Globe2 size={15} aria-hidden="true" />} href={website}>{new URL(website).hostname}</ContactValue> : null],
            ]} />
        </div>
    </section>;
}
