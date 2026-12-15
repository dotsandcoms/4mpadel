export default function PendingTabCount({ count, description = 'pending' }) {
  if (!Number.isSafeInteger(count) || count < 1) return null;
  return <span className="ap-tab-count" data-tone="pending">
    {count.toLocaleString('en-ZA')}
    {description && <span className="ap-visually-hidden"> {description}</span>}
  </span>;
}
