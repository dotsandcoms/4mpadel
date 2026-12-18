import { playingLevel } from '../../utils/playingLevel.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { Dialog, Facts } from './PlayersWorkspace';
import RecordLoading from './RecordLoading';
import { dateLabel, directoryLicense } from './playersData';
import { deletePlayerProfile, playerLoginError, readPlayerAccountPreview, sendPlayerLoginInvitation, setPlayerPassword, withPlayerActionDeadline } from './playerAccountActions';
import { playerPasswordError, playerPasswordRules } from '../../../supabase/functions/_shared/player-password.mjs';
import './PlayerAccountDialog.css';

export function PlayerAccountPreview({ player, client, userId, scopeId, onClose }) {
  const [state, setState] = useState({ loading: true });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    readPlayerAccountPreview(client, player, { userId, scopeId, isCurrent: () => !controller.signal.aborted }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setState({ data }); })
      .catch(error => { if (!controller.signal.aborted) setState({ error: error.message || 'Could not load the player account preview.' }); });
    return () => controller.abort();
  }, [client, player, userId, scopeId, retry]);
  const { profile, entries, licenses } = state.data || {};
  return <Dialog className="pp-account-dialog" kicker="Player directory" title="Preview player account" onClose={onClose}>
    <div className="pp-action-form">
      <p className="pp-notice">Read-only view of the selected player’s 4M profile, registrations and recorded licences. You stay signed in as yourself.</p>
      {state.loading && <RecordLoading label="Checking access and loading the player account…" />}
      {state.error && <div role="alert"><p>{state.error}</p><button type="button" className="ap-secondary" onClick={() => { setState({ loading: true }); setRetry(value => value + 1); }}>Try again</button></div>}
      {profile && <>
        <h3>{profile.name || 'Player'}</h3>
        <Facts entries={[[ 'Home club', profile.home_club ], [ 'Region', profile.region ], [ 'Playing level', playingLevel(profile.category) ], [ 'Rank', profile.rank_label ], [ 'Points', profile.points ], [ 'RankedIn ID', profile.rankedin_id ]]} />
        {profile.bio && <p className="pp-prose">{profile.bio}</p>}
        <section>
          <h3>4M event registrations</h3>
          {entries.length ? <ul>{entries.map(entry => <li key={entry.id}><b>{entry.event}</b> · {dateLabel(entry.date)}{entry.division && ` · ${entry.division}`} · {entry.payment || 'Payment status unavailable'}</li>)}</ul>
            : <p>No active 4M registrations are linked to this player.</p>}
        </section>
        <section>
          <h3>Licence status</h3>
          <p>{directoryLicense(profile).label}</p>
          {licenses.length > 0 && <ul>{licenses.map(licence => <li key={licence.id}>{licence.event_name || `Event ${licence.event_id}`} · {dateLabel(licence.event_date)}</li>)}</ul>}
        </section>
      </>}
      <footer className="pp-actions"><button type="button" className="ap-secondary" onClick={onClose}>Close</button></footer>
    </div>
  </Dialog>;
}

export default function PlayerAccountDialog(props) {
  if (props.action === 'Preview player account') return <PlayerAccountPreview {...props} />;
  return <ManagePlayerAccount {...props} />;
}

function PlayerPasswordForm({ player, busy, attempted, message, onClose, onConfirm }) {
  const id = 'pp-new-password';
  const field = useRef(null);
  const [visible, setVisible] = useState(false);
  const [issue, setIssue] = useState('');
  const unavailable = playerLoginError(player);
  const editable = !unavailable && !attempted;
  useEffect(() => {
    if (editable && message) field.current?.focus();
  }, [editable, message]);
  const submit = event => {
    event.preventDefault();
    if (!editable || busy) return;
    const password = field.current.value;
    const error = playerPasswordError(password);
    if (error) {
      setIssue(error);
      field.current.focus();
      return;
    }
    field.current.value = '';
    setVisible(false);
    onConfirm(password);
  };
  return <form className="pp-action-form pp-password-form" data-sentry-mask onSubmit={submit} aria-busy={busy}>
    <h3>{player.name || 'Player'}</h3>
    {player.email && <p className="pp-password-email">{player.email}</p>}
    {unavailable && <p role="alert" className="pp-notice">{unavailable}</p>}
    {editable && <>
      <p>The player will use this password to sign in. No reset link will be sent.</p>
      <label htmlFor={id}>New password</label>
      <div className="pp-password-field">
        <input ref={field} id={id} name="new-password" type={visible ? 'text' : 'password'}
          autoComplete="new-password" autoCapitalize="none" spellCheck={false} required
          aria-invalid={!!issue} aria-describedby={issue ? `${id}-error ${id}-rules` : `${id}-rules`}
          onChange={() => setIssue('')} />
        <button type="button" className="ap-icon-button" aria-label={visible ? 'Hide password' : 'Show password'}
          aria-controls={id} onClick={() => setVisible(value => !value)}>
          {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
        </button>
      </div>
      {issue && <p id={`${id}-error`} className="pp-danger">{issue}</p>}
      <p id={`${id}-rules`} className="pp-password-rules">{playerPasswordRules}</p>
      <label className="pp-account-confirmation"><input type="checkbox" required /> I verified the selected player</label>
    </>}
    <div role="status">{(busy || message) && <p className="pp-notice">{busy ? 'Setting password…' : message}</p>}</div>
    <footer className="pp-actions">
      <button type="button" className="ap-secondary" disabled={busy} onClick={onClose}>{editable ? 'Cancel' : 'Close'}</button>
      {(editable || busy) && <button type="submit" className="ap-primary" disabled={busy}><KeyRound size={16} aria-hidden="true" />Set password</button>}
    </footer>
  </form>;
}

function ManagePlayerAccount({ action, player, client, userId, scopeId, onClose, onDeleted }) {
  const [reviewed, setReviewed] = useState(false), [busy, setBusy] = useState(false), [attempted, setAttempted] = useState(false), [message, setMessage] = useState('');
  const context = useMemo(() => ({ active: true, client, userId, scopeId, playerId: player?.id }), [client, userId, scopeId, player?.id]), lock = useRef(false);
  useLayoutEffect(() => { context.active = true; return () => { context.active = false; }; }, [context]);
  const invite = action === 'Send login invite';
  const reset = action === 'Reset password';
  const deletion = action === 'Delete player';
  const close = () => { if (!lock.current) onClose(); };
  const confirm = async password => {
    if (lock.current || attempted || (!reset && !reviewed)) return;
    lock.current = true; setBusy(true); setAttempted(true); setMessage('');
    try {
      const result = await withPlayerActionDeadline(guard => {
        if (invite) return sendPlayerLoginInvitation(client, player, guard);
        if (reset) return setPlayerPassword(client, player, password, guard);
        if (deletion) return deletePlayerProfile(client, player, guard);
        throw new Error('Unknown account action.');
      }, { userId, scopeId, isCurrent: () => context.active });
      if (context.active && deletion) onDeleted?.(result);
      else if (context.active) setMessage(reset ? 'Password updated. The player can now sign in with the new password.'
        : 'Invitation requested. Check with the recipient before requesting another link.');
    } catch (error) {
      if (context.active) {
        if (reset && error.code === 'PASSWORD_REJECTED') setAttempted(false);
        setMessage(error.message);
      }
    }
    finally { lock.current = false; if (context.active) setBusy(false); }
  };
  if (reset) return <Dialog className="pp-account-dialog" kicker="Player directory" title={action} onClose={close} busy={busy}>
    <PlayerPasswordForm player={player} busy={busy} attempted={attempted} message={message} onClose={close} onConfirm={confirm} />
  </Dialog>;
  return <Dialog className="pp-account-dialog" kicker="Player directory" title={action} onClose={close} busy={busy}><div className="pp-action-form">
    <h3>{player?.name || 'Player'}</h3>
    <p>{deletion ? 'Player' : 'Recipient'} <strong>{player?.email || player?.name || 'No email recorded'}</strong></p>
    <p>{invite ? 'Send a sign-in link to this address.'
      : 'Permanently delete this player profile. The account used to sign in is managed separately.'}</p>
    <label className="pp-account-confirmation"><input type="checkbox" checked={reviewed} disabled={busy || attempted} onChange={event => setReviewed(event.target.checked)} /> I verified the selected player</label>
    {message && <p role="status" className="pp-notice">{message}</p>}
    <footer className="pp-actions">
      <button className="ap-secondary" disabled={busy} onClick={close}>Close</button>
      <button type="button" className={deletion ? 'ap-danger-button' : 'ap-primary'} disabled={!reviewed || busy || attempted || (!deletion && !player?.email)} onClick={() => confirm()}>
        {busy ? 'Please wait…' : deletion ? 'Delete player profile' : 'Send login invite'}
      </button>
    </footer>
  </div></Dialog>;
}
