import React from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { useAccountSecurity } from './useAccountSecurity';
import BankingVerification from './BankingVerification';
import MessagingAuthenticator from './MessagingAuthenticator';

const button = 'min-h-11 rounded-xl border border-white/15 px-4 py-3 text-sm font-semibold hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-padel-green disabled:opacity-40';
const field = 'mt-2 block w-full rounded-xl border border-white/15 bg-white/5 p-3 text-base text-white focus:outline-none focus:ring-2 focus:ring-padel-green';
const date = value => new Date(value).toLocaleString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export default function AccountSecurity({ userId, canRecover = false }) {
    const {
        account, pending, code, setCode, name, setName, intent, setIntent, addReady, setAddReady,
        removeReady, setRemoveReady, busy, error, feedback, hidden, recoveryReady, email, target,
        selected, reason, confirmed, review, setReview, history, enroll, verifyEnrollment, cancelEnrollment,
        freshVerified, remove, lookup, reset, canReview, editing, changeEmail, changeFactor, changeReason,
        changeConfirmation, reviewReset, loadRecoveryHistory
    } = useAccountSecurity(userId);
    return <section className="max-w-4xl space-y-6 text-white" aria-label="Account security">
        <header><p className="text-xs font-bold uppercase tracking-[0.2em] text-padel-green">Account access</p><h2 className="mt-2 text-3xl font-bold">Security</h2><p className="mt-3 text-sm leading-6 text-gray-400">Keep a backup authenticator so you can access 4M when your usual phone is unavailable.</p>{account && <p className="mt-2 break-all text-sm text-gray-300">Signed in as <strong className="text-white">{account.email}</strong></p>}</header>
        {error && <p role="alert" className="rounded-xl border border-red-400/30 bg-red-400/10 p-4 text-sm text-red-200">{error}</p>}
        <p role="status" className="text-sm leading-6 text-padel-green">{feedback}</p>
        {!account ? <p className="text-sm text-gray-400">Loading authenticators…</p> : hidden ? <p className="text-sm text-gray-400">Account details hidden while this page is in the background.</p> : <>
            <section className="rounded-2xl border border-white/10 bg-white/5 p-5 sm:p-6 space-y-5" aria-labelledby="connected-authenticators">
                <div className="flex items-center gap-3"><KeyRound size={20} aria-hidden="true" /><h3 id="connected-authenticators" className="text-lg font-semibold">Your authenticators</h3></div>
                <p className="text-sm leading-6 text-gray-300">Each authenticator belongs to this login email and protects banking and account recovery. Add a backup on a separate device or in a secure password manager.</p>
                {account.factors.length > 0 && <ul className="divide-y divide-white/10">{account.factors.map(factor => <li key={factor.id} className="flex flex-wrap items-center justify-between gap-4 py-4"><div className="min-w-0"><h4 className="break-words font-medium">{factor.friendly_name || 'Authenticator app'}</h4>{factor.created_at && <p className="mt-1 text-xs text-gray-400">Connected {date(factor.created_at)}</p>}</div><button className={button} disabled={editing} onClick={() => { setRemoveReady(null); setIntent({ kind: 'remove', factor }); }}>Remove<span className="sr-only"> {factor.friendly_name || 'authenticator'}</span></button></li>)}</ul>}
                {!pending && !intent && !removeReady && (account.factors.length === 0 || addReady) && <label className="block max-w-md text-sm">Name this authenticator<input className={field} name="authenticator-name" autoComplete="off" maxLength={50} value={name} onChange={event => setName(event.target.value)} disabled={busy} /></label>}
                {(pending || account.factors.length === 0 && !intent) && <MessagingAuthenticator accountEmail={account.email} factor={pending?.factor || ''} secret={pending?.secret || ''} qrCode={pending?.qrCode || ''} code={code} busy={busy} onSetup={enroll} onCode={setCode} onVerify={verifyEnrollment} buttonClass={button} fieldClass={field} />}
                {pending && <button className={button} disabled={busy} onClick={cancelEnrollment}>Cancel setup</button>}
                {account.factors.length > 0 && !pending && !intent && !removeReady && (addReady ? <div className="flex flex-wrap gap-3"><button className={button} disabled={busy} onClick={enroll}>Show setup QR</button><button className={button} disabled={busy} onClick={() => setAddReady(false)}>Cancel</button></div> : <button className={button} disabled={editing} onClick={() => setIntent({ kind: 'add' })}>Add backup authenticator</button>)}
                {intent && <BankingVerification allowEnrollment={false} purpose={intent.kind === 'add' ? 'add a backup authenticator' : intent.kind === 'remove' ? 'review removing this authenticator' : 'recover another administrator’s access'} onVerified={freshVerified} onCancel={() => setIntent(null)} />}
                {removeReady && <div className="space-y-4 rounded-xl border border-red-400/25 p-4"><h4 className="font-semibold">Remove {removeReady.friendly_name || 'this authenticator'}?</h4><p className="text-sm leading-6 text-gray-300">Its codes will stop working. {account.factors.length === 1 ? 'This is your last authenticator. Set up a new one before using protected banking or account recovery tools.' : 'Your other connected authenticators will remain available.'}</p><div className="flex flex-wrap gap-3"><button className={button} disabled={busy} onClick={remove}>Remove authenticator</button><button className={button} disabled={busy} onClick={() => setRemoveReady(null)}>Keep authenticator</button></div></div>}
            </section>
            {canRecover ? <section className="rounded-2xl border border-white/10 bg-white/5 p-5 sm:p-6 space-y-5" aria-labelledby="assisted-recovery">
                <div className="flex items-center gap-3"><ShieldCheck size={20} aria-hidden="true" /><h3 id="assisted-recovery" className="text-lg font-semibold">Help another administrator recover access</h3></div>
                <p className="text-sm leading-6 text-gray-300">A Super Admin with a working authenticator can reset lost connections for another administrator or event organiser. Verify their identity directly before resetting. Every reset records your account, the affected account and your reason.</p>
                {!recoveryReady ? <button className={button} disabled={editing || account.factors.length === 0} onClick={() => { setIntent({ kind: 'recover' }); setReview(false); }}>Verify to recover another account</button> : <>
                    <form onSubmit={lookup} className="flex flex-wrap items-end gap-3"><label className="min-w-0 flex-1 text-sm">Administrator or organiser email<input className={field} name="recovery-email" type="email" required autoComplete="off" maxLength={254} value={email} disabled={busy || review} onChange={event => changeEmail(event.target.value)} /></label><button type="submit" className={button} disabled={busy || review}>Find account</button></form>
                    {target && <div className="space-y-4 border-t border-white/10 pt-5"><h4 className="break-all font-semibold">{review ? 'Review reset for ' : 'Connected authenticators for '}{target.email}</h4>
                        {target.factors.length === 0 ? <p className="text-sm text-gray-300">This account has no authenticator connections. They can sign in and select Set up authenticator.</p> : <>
                            <fieldset disabled={busy || review}><legend className="mb-3 text-sm text-gray-300">Select the connections they have lost</legend><div className="space-y-3">{target.factors.map(factor => <label key={factor.id} className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={selected.includes(factor.id)} onChange={event => changeFactor(factor.id, event.target.checked)} /><span className="break-words">{factor.friendly_name || 'Authenticator app'} <span className="text-gray-400">· {factor.status === 'verified' ? 'Connected' : 'Unfinished setup'}</span></span></label>)}</div></fieldset>
                            <label className="block text-sm">How did you verify their identity?<textarea className={field} name="recovery-reason" rows={3} minLength={20} maxLength={500} disabled={busy || review} value={reason} onChange={event => changeReason(event.target.value)} placeholder="For example: confirmed the request directly with the account owner by phone." /></label>
                            <label className="flex min-h-11 items-start gap-3 text-sm leading-6"><input type="checkbox" className="mt-1" checked={confirmed} disabled={busy || review} onChange={event => changeConfirmation(event.target.checked)} /><span>I verified this person’s identity outside this request and confirmed they need these connections reset.</span></label>
                            {review && <p className="rounded-xl border border-red-400/25 p-4 text-sm leading-6 text-gray-300">Resetting signs this person out of their existing sessions. They must sign in again and set up a new authenticator for protected banking and account recovery. Their account permissions stay in place.</p>}
                            <div className="flex flex-wrap gap-3">{review ? <><button className={button} disabled={busy || !canReview} onClick={reset}>{busy ? 'Resetting authenticators…' : 'Reset selected authenticators'}</button><button className={button} disabled={busy} onClick={() => setReview(false)}>Go back</button></> : <button className={button} disabled={busy || !canReview} onClick={reviewReset}>Review reset</button>}</div>
                        </>}
                    </div>}
                    <button className={button} disabled={busy} onClick={loadRecoveryHistory}>Refresh recovery history</button>
                    {history && <div className="space-y-3"><h4 className="font-semibold">Your recent recoveries</h4>{history.length ? <ul className="divide-y divide-white/10">{history.map(row => <li key={row.id} className="py-3 text-sm"><p className="break-all">{row.target_email} · {row.state === 'completed' ? 'Completed' : row.state === 'failed' ? 'Needs another attempt' : 'Processing — check before retrying'}</p><p className="mt-1 text-xs text-gray-400">{date(row.created_at)}</p></li>)}</ul> : <p className="text-sm text-gray-400">You have not started any account recoveries.</p>}</div>}
                </>}
                {!account.factors.length && <p className="text-sm text-gray-400">Set up your own authenticator first, or ask another verified Super Admin to recover the affected account.</p>}
            </section> : <p className="text-sm leading-6 text-gray-400">Lost access to all your authenticators? Ask a 4M Super Admin to verify your identity and reset the lost connections, or <a className="text-white underline underline-offset-4" href="/contact">contact 4M support</a>.</p>}
        </>}
    </section>;
}
