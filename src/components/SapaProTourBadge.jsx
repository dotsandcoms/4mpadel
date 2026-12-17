import badge from '../../mobile/assets/images/events/sapa-pro-tour.svg';

export default function SapaProTourBadge({ className = '' }) {
    return <img src={badge} alt="SAPA Pro Tour" width="38" height="16"
        className={`inline-block shrink-0 align-middle ${className}`} />;
}
