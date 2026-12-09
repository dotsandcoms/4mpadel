import { useEffect, useState } from 'react';
import { exactMemberEmail, federationRoles, loadFederationMembers, reviewFederationMember, searchFederationPlayers, submitFederationMember } from './federationMembers.js';
import { useEventOperation } from './useEventOperation.js';

const labels = { add_member: 'Add member', change_role: 'Change role', remove_member: 'Remove member' };
const messages = { add_member: 'Member added.', change_role: 'Member role updated.', remove_member: 'Member removed.' };

function RoleSelect({ label, value, onChange }) {
    return <label>{label}<select value={value} onChange={event => onChange(event.target.value)}>
        {federationRoles.map(role => <option key={role} value={role}>{role}</option>)}
    </select></label>;
}

export default function FederationMembersDialog({ federation, client, session, scopeId, canSearchDirectory, onClose, onBusyChange }) {
    const userId = session?.user?.id;
    const { bindDialog, close, run, busy, error, result } = useEventOperation({
        client, event: federation, session, scopeId, onClose, onBusyChange, lockScroll: false,
    });
    const [memberList, setMemberList] = useState(null);
    const [query, setQuery] = useState('');
    const [search, setSearch] = useState(null);
    const [player, setPlayer] = useState(null);
    const [role, setRole] = useState('admin');
    const [roles, setRoles] = useState({});
    const [review, setReview] = useState(null);
    const [validation, setValidation] = useState('');
    const members = memberList?.rows;
    const canSearch = canSearchDirectory ? query.trim().length >= 2 : exactMemberEmail(query);

    useEffect(() => {
        const controller = new AbortController();
        loadFederationMembers(client, federation.id, { userId, scopeId, signal: controller.signal }).then(rows => {
            if (!controller.signal.aborted) setMemberList({ rows });
        }).catch(issue => {
            if (!controller.signal.aborted) setMemberList({ error: issue.message });
        });
        return () => controller.abort();
    }, [client, federation.id, userId, scopeId]);

    useEffect(() => {
        if (!members || player || review || !canSearch) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            searchFederationPlayers(client, federation.id, query, members, { userId, scopeId, signal: controller.signal }).then(rows => {
                if (!controller.signal.aborted) setSearch({ query, rows });
            }).catch(issue => {
                if (!controller.signal.aborted) setSearch({ query, error: issue.message });
            });
        }, 250);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [client, federation.id, userId, scopeId, members, player, query, review, canSearch]);

    function prepare(action, input) {
        setValidation('');
        try {
            setReview(reviewFederationMember(federation.id, action, input));
        } catch (issue) {
            setValidation(issue.message);
        }
    }

    function submit(event) {
        event.preventDefault();
        if (review) run(checks => submitFederationMember(client, review, { userId, scopeId, ...checks }));
        else prepare('add_member', { player, role });
    }

    return <dialog ref={bindDialog} className="ap-payment-dialog of-dialog" aria-labelledby="federation-members-title" onCancel={event => { event.preventDefault(); close(); }}>
        <header><div><p>{federation.name}</p><h2 id="federation-members-title">Federation members</h2></div>
            <button type="button" aria-label="Close federation members" disabled={busy} onClick={close}>×</button></header>
        <form onSubmit={submit}>
            {result ? <p role="status">{messages[result.action]}</p> : review ? <section className="of-notice">
                <h3>Review {labels[review.action].toLowerCase()}</h3>
                <p><strong>{review.label}</strong> · {review.expected.email}</p>
                {review.action === 'remove_member' ? <p>Remove this member’s access to {federation.name}.</p>
                    : <p>{review.action === 'change_role' ? `Change ${review.expected.role} to ${review.role}` : `Grant ${review.role} access`} for {federation.name}.</p>}
            </section> : memberList?.error ? <p role="alert">{memberList.error}</p> : !members ? <p role="status">Loading members…</p> : <>
                {members.length ? <div className="of-decision-list"><ul>{members.map(member => {
                    const selectedRole = roles[member.id] || member.role;
                    return <li key={member.id}>
                        <strong>{member.players?.name || member.user_email}</strong><span>{member.user_email} · {member.role}</span>
                        <RoleSelect label={`Role for ${member.user_email}`} value={selectedRole}
                            onChange={value => setRoles(previous => ({ ...previous, [member.id]: value }))}/>
                        <button type="button" className="ap-secondary" disabled={selectedRole === member.role}
                            onClick={() => prepare('change_role', { member, role: selectedRole })}>Review role change</button>
                        <button type="button" className="ap-secondary" onClick={() => prepare('remove_member', { member })}>Review member removal</button>
                    </li>;
                })}</ul></div> : <p>No members recorded.</p>}
                <fieldset className="of-fields">
                    <legend>Add an existing player</legend>
                    {player ? <p><strong>{player.name || player.email}</strong> · {player.email} <button type="button" className="ap-secondary"
                        onClick={() => { setPlayer(null); setSearch(null); }}>Change player</button></p> : <div className="of-nested">
                        <label>{canSearchDirectory ? 'Find an existing player' : 'Find an existing player by full email'}
                            <input type="search" inputMode={canSearchDirectory ? 'search' : 'email'} value={query}
                                onChange={event => { setQuery(event.target.value); setSearch(null); }}/></label>
                        {search?.query === query && (search.error ? <p role="alert">{search.error}</p> : search.rows.length ? search.rows.map(candidate =>
                            <button key={candidate.id} type="button" className="ap-secondary" onClick={() => setPlayer(candidate)}>
                                Select {candidate.name || candidate.email} ({candidate.email})
                            </button>) : <p role="status">No available players match this search.</p>)}
                    </div>}
                    <RoleSelect label="New member role" value={role} onChange={setRole}/>
                </fieldset>
            </>}
            {(validation || error) && <p role="alert">{validation || error}</p>}
            <footer><button type="button" className="ap-secondary" disabled={busy} onClick={close}>{result ? 'Done' : 'Close'}</button>
                {review && !result && <button type="button" className="ap-secondary" disabled={busy || Boolean(error)} onClick={() => setReview(null)}>Back</button>}
                {!result && members && <button className={review?.action === 'remove_member' ? 'ap-danger' : 'ap-primary'}
                    disabled={busy || Boolean(error) || (!review && !player)}>{busy ? 'Saving…' : review ? `Confirm ${labels[review.action].toLowerCase()}` : 'Review member addition'}</button>}
            </footer>
        </form>
    </dialog>;
}
