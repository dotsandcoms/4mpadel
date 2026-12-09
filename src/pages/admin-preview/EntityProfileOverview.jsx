import { Building2, Globe2, Mail, Phone, ShieldCheck, X } from 'lucide-react';

const labelStatus = value => !value ? 'Status pending' : value[0].toUpperCase() + value.slice(1).replace(/_/g, ' ');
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
            <h2 id="of-profile-title">{creating ? 'Create federation' : row.name}</h2>
            {!creating && <div className="of-profile-badges" aria-label="Profile status">
                <span className={`ap-status ap-status--${statusTone(row.status)}`}>{labelStatus(row.status)}</span>
                {federation && row.verified && <span className="ap-status ap-status--positive"><ShieldCheck size={13} aria-hidden="true" /> Verified</span>}
            </div>}
        </div>
        <button type="button" className="of-profile-close" disabled={busy} onClick={onClose} aria-label="Close profile"><X size={21} aria-hidden="true" /></button>
    </header>;
}

function Facts({ title, facts }) {
    const visible = facts.filter(([, value]) => value != null && value !== '');
    return <section className="of-profile-facts" aria-label={title}>
        <h4>{title}</h4>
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
    return <section className="of-profile-overview" aria-labelledby="of-overview-title">
        <div className="of-profile-section-heading"><h3 id="of-overview-title">Overview</h3>
            {readOnly && <span className="ap-status ap-status--neutral">Read-only profile</span>}
        </div>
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
