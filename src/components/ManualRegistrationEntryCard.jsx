import React from 'react';
import { ArrowRightLeft, Check, CreditCard, Loader2, User, UserPlus } from 'lucide-react';

export const PaymentBadge = ({ paid, label, compact = false, className = '' }) => (
    <span
        className={`inline-flex items-center justify-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${compact ? 'max-w-[80px] sm:max-w-none whitespace-normal sm:whitespace-nowrap text-center leading-tight min-h-6' : 'whitespace-nowrap'} ${
            paid
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-amber-50 text-amber-800 border-amber-200'
        } ${className}`}
    >
        {paid && <Check size={10} strokeWidth={2.5} className="shrink-0" />}
        {label}
    </span>
);

const PersonCell = ({ role, name, avatarUrl, paid, label }) => (
    <div className="min-w-0">
        <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-slate-100 border border-slate-200/80 flex items-center justify-center shrink-0 overflow-hidden shadow-sm">
                {avatarUrl ? (
                    <img src={avatarUrl} alt={name} className="w-full h-full object-cover" />
                ) : (
                    <User size={16} className="text-slate-500" />
                )}
            </div>
            <div className="min-w-0 flex-1">
                <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide leading-none mb-0.5">
                    {role}
                </p>
                <p className="text-sm font-medium text-slate-900 truncate leading-tight">{name}</p>
            </div>
        </div>
        <div className="mt-2.5">
            <PaymentBadge paid={paid} label={label} />
        </div>
    </div>
);

/**
 * @param {object} props
 * @param {object} props.entry — registrationEntries item
 * @param {string} props.playerName — display name for the registrant
 * @param {string} [props.playerAvatar]
 * @param {string} [props.partnerAvatar]
 * @param {'panel'|'banner'} [props.variant]
 * @param {string} [props.accent]
 * @param {string} [props.btnTextColor]
 * @param {() => void} [props.onAddPartner]
 * @param {() => void} [props.onPay]
 * @param {() => void} [props.onWithdraw]
 * @param {() => void} [props.onSwitch]
 * @param {() => void} [props.onRemovePartner]
 * @param {string} [props.withdrawLabel]
 * @param {boolean} [props.showActions]
 * @param {boolean} [props.hideDivision] — weekly / no-division events
 */
const ManualRegistrationEntryCard = ({
    entry,
    playerName = 'You',
    playerAvatar,
    partnerAvatar,
    variant = 'panel',
    accent = '#CCFF00',
    btnTextColor = '#0a0a0a',
    onAddPartner,
    onPay,
    onPayForPartner,
    partnerPaymentAmount,
    partnerPaymentBusy = false,
    partnerPaymentDisabled = false,
    onWithdraw,
    onSwitch,
    onRemovePartner,
    onReplacePartner,
    withdrawLabel = 'Withdraw',
    showActions = false,
    hideDivision = false,
}) => {
    const shellClass = variant === 'banner'
        ? 'rounded-xl border border-white/80 bg-white shadow-sm shadow-green-900/5'
        : 'rounded-xl border border-slate-200/80 bg-slate-50/50';

    const playerPaid = entry.isPaid;
    const playerLabel = playerPaid ? 'Paid & Confirmed' : 'Payment Pending';
    const partnerPaid = entry.partnerPaid;
    const partnerLabel = entry.partnerPaymentLabel || (partnerPaid ? 'Paid & Confirmed' : 'Payment Pending');
    const showHeader = !hideDivision || (entry.wasAddedByPartner && entry.addedByName);

    return (
        <div className={`${shellClass} p-3.5 sm:p-4`}>
            {showHeader && (
                <>
                    <div className="min-w-0">
                        {!hideDivision && (
                            <>
                                <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wide leading-none mb-1">
                                    Division
                                </p>
                                <p className="text-sm font-semibold text-slate-900 leading-snug">{entry.division}</p>
                            </>
                        )}
                        {entry.wasAddedByPartner && entry.addedByName && (
                            <p className={`text-[11px] text-slate-500 font-normal ${hideDivision ? '' : 'mt-0.5'}`}>
                                Added by {entry.addedByName}
                            </p>
                        )}
                    </div>
                    <div className="my-2.5 border-t border-slate-200/70" />
                </>
            )}

            <div className={`flex gap-3 ${entry.hasPartner || entry.canAddPartner ? '' : 'flex-col'}`}>
                <div className={entry.hasPartner || entry.canAddPartner ? 'flex-1 min-w-0' : 'w-full'}>
                    <PersonCell role="Player" name={playerName} avatarUrl={playerAvatar} paid={playerPaid} label={playerLabel} />
                    {showActions && entry.canWithdraw && (onSwitch || onWithdraw) && (
                        <div className="mt-2 flex flex-wrap gap-2">
                            {onSwitch && (
                                <button
                                    type="button"
                                    onClick={onSwitch}
                                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border border-violet-200 text-violet-700 bg-white hover:bg-violet-50 transition-colors"
                                >
                                    <ArrowRightLeft size={13} />
                                    Switch division
                                </button>
                            )}
                            {onWithdraw && (
                                <button
                                    type="button"
                                    onClick={onWithdraw}
                                    className="text-xs font-semibold px-4 py-1.5 rounded-lg border border-red-200 text-red-600 bg-white hover:bg-red-50 transition-colors"
                                >
                                    {withdrawLabel}
                                </button>
                            )}
                        </div>
                    )}
                </div>

                {entry.hasPartner ? (
                    <div className="flex-1 min-w-0">
                        <PersonCell
                            role="Partner"
                            name={entry.partnerName}
                            avatarUrl={partnerAvatar || entry.partnerAvatarUrl}
                            paid={partnerPaid}
                            label={partnerLabel}
                        />
                        {showActions && onReplacePartner && entry.canReplacePartner && (
                            <button type="button" onClick={onReplacePartner}
                                className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border border-emerald-200 text-emerald-700 bg-white hover:bg-emerald-50 focus-visible:outline-2 focus-visible:outline-emerald-500">
                                <ArrowRightLeft size={13} /> Replace partner · Free
                            </button>
                        )}
                        {showActions && onRemovePartner && entry.isBookingOwner && entry.canWithdraw && (
                            <button
                                type="button"
                                onClick={onRemovePartner}
                                className="mt-2 text-xs font-semibold px-4 py-1.5 rounded-lg border border-red-200 text-red-600 bg-white hover:bg-red-50 transition-colors"
                            >
                                {partnerPaid ? 'Remove partner' : 'Cancel pending entry'}
                            </button>
                        )}
                    </div>
                ) : entry.canAddPartner ? (
                    <div className="flex-1 min-w-0 flex items-center">
                        <button
                            type="button"
                            onClick={onAddPartner}
                            className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-2.5 py-2 rounded-lg border border-dashed border-slate-300 text-slate-700 bg-white hover:bg-slate-50 hover:border-slate-400 transition-colors"
                        >
                            <UserPlus size={14} className="shrink-0" style={{ color: accent }} />
                            Add Partner
                        </button>
                    </div>
                ) : null}
            </div>

            {showActions && onPayForPartner && (
                <button
                    type="button"
                    onClick={onPayForPartner}
                    disabled={partnerPaymentDisabled}
                    aria-busy={partnerPaymentBusy}
                    aria-label={`Pay for partner, ${entry.partnerName || 'entry fee'}, ${partnerPaymentAmount}`}
                    className="mt-3 flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-left text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700 disabled:opacity-60"
                >
                    <span className="flex items-center gap-2">
                        {partnerPaymentBusy
                            ? <Loader2 size={16} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" />
                            : <CreditCard size={16} className="shrink-0" aria-hidden="true" />}
                        Pay for partner
                    </span>
                    <span className="shrink-0 tabular-nums">{partnerPaymentAmount}</span>
                </button>
            )}

            {showActions && onPay && (
                <>
                    <div className="my-3 border-t border-slate-200/70" />
                    <div className="flex items-center justify-end">
                        <button
                            type="button"
                            onClick={onPay}
                            className="text-xs font-semibold px-3.5 py-1.5 rounded-lg transition-opacity hover:opacity-90"
                            style={{ backgroundColor: accent, color: btnTextColor }}
                        >
                            Pay
                        </button>
                    </div>
                </>
            )}
        </div>
    );
};

export default ManualRegistrationEntryCard;
