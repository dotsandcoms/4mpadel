import { emailBadge, emailContentMarker, emailDetails, emailLink, emailStyles, escapeEmailHtml, renderEmail } from '../_shared/email-layout.ts';
import { registrationEmailAllowed } from './registration-payment.ts';
import { hostDivisionMoveNoticeScope, sendReviewedHostDivisionMoveNotices } from './host-division-move-notices.mjs';
import { hostDirectoryPartnerInviteScope, sendHostDirectoryPartnerInvite } from './host-directory-partner-invite.mjs';
import { broadcastBatchSize, broadcastCapability, emailBroadcastAuthorized, reviewedBroadcastBatch } from './broadcast-authority.mjs';
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const fmtR = (n: number) => `R ${Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 0 })}`;

const CLUB_EMAIL_TEMPLATES = new Set([
  'club_applied',
  'admin_club_applied',
  'club_approved',
  'club_rejected',
  'club_member_added',
  'club_claim_applied',
  'admin_club_claim_applied',
  'club_claim_invite',
  'club_claim_approved',
  'club_claim_rejected',
]);

type EventCardDetails = {
  division?: string;
  partnerName?: string;
  formerPartnerName?: string;
  amount?: string;
  amountDue?: string;
  paid?: boolean;
  pendingPayment?: boolean;
  payUrl?: string;
  statusOverride?: string;
  comped?: boolean;
};

function generateEventCardHtml(eventInfo: any, vars: EventCardDetails) {
  const venue = [eventInfo.venue, eventInfo.city].filter(Boolean).join(', ');
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(eventInfo.address + ' ' + (eventInfo.venue || ''))}`;
  const rows: Array<[string, string]> = [];
  if (eventInfo.event_dates) {
    const starts = eventInfo.start_time ? `<br>Starts at ${escapeEmailHtml(eventInfo.start_time)}` : '';
    rows.push(['Event dates', escapeEmailHtml(eventInfo.event_dates) + starts]);
  }
  if (venue) {
    rows.push(['Venue', escapeEmailHtml(venue) + (eventInfo.address ? `<br>${emailLink(mapUrl, 'View location map')}` : '')]);
  }
  if (vars.division) rows.push(['Division', escapeEmailHtml(vars.division)]);
  if (vars.formerPartnerName) {
    rows.push(['Former partner (withdrawn)', escapeEmailHtml(vars.formerPartnerName)]);
  } else if (vars.partnerName) {
    rows.push(['Partner', escapeEmailHtml(vars.partnerName)]);
  }

  const isWithdrawn = vars.statusOverride?.toLowerCase() === 'withdrawn';
  const amountDue = String(vars.amountDue || '').replace(/\s/g, '').toUpperCase();
  const hasOutstanding = Boolean(amountDue) && amountDue !== 'R0.00' && amountDue !== 'R0';
  const isPending = vars.paid !== true && (hasOutstanding || Boolean(vars.payUrl) || vars.pendingPayment === true);
  if (isWithdrawn) {
    rows.push(['Registration status', emailBadge('Withdrawn', 'danger')]);
  } else if (isPending) {
    const pending = emailBadge('Payment Pending', 'warning');
    rows.push(hasOutstanding
      ? ['Amount due', `${escapeEmailHtml(vars.amountDue)}<br>${pending}`]
      : ['Payment status', pending]);
  } else if (vars.comped) {
    rows.push(['Amount due', `R 0.00<br>${emailBadge('Complimentary Entry', 'complimentary')}`]);
  } else if (vars.paid === true || vars.amount || vars.amountDue) {
    rows.push(['Amount paid', `${escapeEmailHtml(vars.amount || 'R 0.00')}<br>${emailBadge('Paid', 'positive')}`]);
  }

  if (eventInfo.organiser_name) {
    const email = eventInfo.organiser_email;
    const phone = eventInfo.organiser_phone;
    rows.push(['Event host', [
      escapeEmailHtml(eventInfo.organiser_name),
      email ? emailLink(`mailto:${email}`, email) : '',
      phone ? escapeEmailHtml(phone) : '',
    ].filter(Boolean).join('<br>')]);
  }
  return rows.length ? emailDetails(eventInfo.event_name || 'Event details', rows) : '';
}

async function generateEmailBody(
  supabaseAdmin: any,
  template: string,
  vars: any
): Promise<{ subject: string; html: string }> {
  let subject = '';
  let contentHtml = '';
  let actionUrl = '';
  let actionLabel = '';
  let section = CLUB_EMAIL_TEMPLATES.has(template) ? 'Clubs' : 'Events';

  // 1. Fetch calendar event details if eventId is provided to enrich variables
  let eventInfo: any = null;
  const eventId = vars.eventId || vars.event_id;
  if (eventId) {
    try {
      const { data } = await supabaseAdmin
        .from('calendar')
        .select('*')
        .eq('id', eventId)
        .maybeSingle();
      if (data) {
        eventInfo = data;
        vars.eventName = vars.eventName || eventInfo.event_name;
        vars.eventDates = vars.eventDates || eventInfo.event_dates;
        vars.venue = vars.venue || eventInfo.venue;
        vars.city = vars.city || eventInfo.city;
        vars.address = vars.address || eventInfo.address;
        vars.organiserName = vars.organiserName || eventInfo.organiser_name;
        vars.organiserEmail = vars.organiserEmail || eventInfo.organiser_email;
        vars.organiserPhone = vars.organiserPhone || eventInfo.organiser_phone;
        vars.rulesRegs = vars.rulesRegs || eventInfo.rules_regs;
        vars.eventUrl = vars.eventUrl || `https://4mpadel.co.za/calendar/${eventInfo.slug || eventInfo.id}`;
      }
    } catch (err) {
      console.error('Database Event Query Error:', (err as Error).message);
    }
  }

  const paymentMethod = String(vars.paymentMethod || eventInfo?.payment_method || (eventInfo?.allow_payments === false ? 'free' : 'platform'));
  const usesManualEntryPayment = paymentMethod === 'eft' || paymentMethod === 'external';
  const manualPaymentName = paymentMethod === 'eft' ? 'EFT' : 'the organiser’s external payment page';
  const externalPaymentUrl = String(vars.externalPaymentUrl || eventInfo?.external_payment_url || '');
  const eftDetailsHtml = paymentMethod === 'eft' ? `
    <div style="${emailStyles.notice}">
      <h2 style="${emailStyles.subheading}">EFT payment details</h2>
      <p style="font-size: 13.5px; line-height: 1.7; color: #171a17; margin: 0;">
        <strong>Bank:</strong> ${escapeEmailHtml(eventInfo?.payment_bank_name || 'Contact the organiser')}<br/>
        <strong>Account:</strong> ${escapeEmailHtml(eventInfo?.payment_account_name || '—')}<br/>
        <strong>Account number:</strong> ${escapeEmailHtml(eventInfo?.payment_account_number || '—')}<br/>
        <strong>Branch code:</strong> ${escapeEmailHtml(eventInfo?.payment_branch_code || '—')}
        ${eventInfo?.payment_reference_note ? `<br/><strong>Reference:</strong> ${escapeEmailHtml(eventInfo.payment_reference_note)}` : ''}
      </p>
    </div>
  ` : '';
  const manualPaymentNoticeHtml = usesManualEntryPayment ? `
    <div style="${emailStyles.notice}">
      <p style="font-size: 13.5px; line-height: 1.6; color: #765a00; margin: 0; font-weight: 600;">
        Your registration is recorded as <strong>payment pending</strong>. Complete payment via ${manualPaymentName}. The event organiser must verify it and mark your entry as paid in Event Manager before it is confirmed.
      </p>
    </div>
    ${eftDetailsHtml}
  ` : '';

  // For confirmation emails, the partner shown on the card can be missing or a
  // placeholder ("TBD") when the registrant joined via a partner invite — in that
  // case the pairing lives on their event_registrations row, not in the payment
  // metadata that the caller passed. Resolve the real partner from the database so
  // the confirmation card is accurate.
  if (
    (template === 'event_registration' || template === 'payment_confirmation' || template === 'division_changed') &&
    eventId &&
    vars.recipientEmail &&
    (!vars.partnerName || String(vars.partnerName).trim() === '' || vars.partnerName === 'TBD')
  ) {
    try {
      const { data: regRows } = await supabaseAdmin
        .from('event_registrations')
        .select('partner_name')
        .eq('event_id', eventId)
        .ilike('email', String(vars.recipientEmail))
        .neq('status', 'withdrawn');
      const partnerNames = [
        ...new Set(
          (regRows || [])
            .map((r: any) => String(r.partner_name || '').trim())
            .filter((n: string) => n.length > 0),
        ),
      ];
      if (partnerNames.length > 0) {
        vars.partnerName = partnerNames.join(', ');
      }
    } catch (err) {
      console.error('Partner name lookup failed:', (err as Error).message);
    }
  }

  // Complimentary entries must never inherit outstanding fees or payment links.
  if (template === 'entry_comped') {
    vars = { ...vars, comped: true, paid: true, amount: 'R 0.00', amountDue: 'R 0.00', payUrl: '', statusOverride: '' };
  }

  const cardVars = usesManualEntryPayment && !vars.paid && (
    template === 'event_entry' || template === 'event_registration' || template === 'partner_invite'
  ) ? { ...vars, pendingPayment: true } : vars;
  const eventCardHtml = eventInfo ? generateEventCardHtml(eventInfo, cardVars) : '';

  switch (template) {
    case 'broadcast':
      section = 'Announcements';
      subject = vars.subject || 'Important Update from 4M Padel';
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">${escapeEmailHtml(subject)}</h1>
        <div style="font-size:15px;line-height:1.6;white-space:pre-wrap;">${vars.message || ''}</div>
      `;
      if (vars.actionUrl) actionUrl = vars.actionUrl;
      if (vars.actionLabel) actionLabel = vars.actionLabel;
      break;

    case 'welcome':
      section = 'Player profile';
      subject = 'Welcome to 4M Padel South Africa! 🎾';
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Welcome to the Court, ${escapeEmailHtml(vars.name || 'Player')}!</h1>
        <p style="${emailStyles.body}">
          Your official SAPA-linked player profile is active and ready. With 4M Padel, you can easily discover sanctioned tournaments, register with partners, and track your rolling ranking points live.
        </p>
        <div style="${emailStyles.panel}">
          <h2 style="${emailStyles.subheading}">Getting Started</h2>
          <ul style="margin: 0; padding-left: 20px; font-size: 13.5px; color: #171a17; line-height: 1.8;">
            <li style="margin-bottom: 8px;"><strong>SAPA License:</strong> Verify your membership license in your profile to play in sanctioned events.</li>
            <li style="margin-bottom: 8px;"><strong>Find Tournaments:</strong> Browse the active calendar to register for upcoming tiers.</li>
            <li style="margin-bottom: 0;"><strong>Track Rankings:</strong> View your live rolling points as soon as matches are uploaded!</li>
          </ul>
        </div>
        <p style="font-size: 14px; line-height: 1.6; color: #626861; margin-bottom: 0;">
          To play in sanctioned tier events and earn official ranking points, make sure to verify your SAPA membership licence directly inside your profile.
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/profile';
      actionLabel = 'View My Profile';
      break;

    case 'event_entry':
      section = 'Registrations';
      subject = usesManualEntryPayment
        ? `Registration received — payment pending: ${vars.eventName || 'Tournament'}`
        : `Registration Confirmed: ${vars.eventName || 'Tournament'}! 🏆`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">${usesManualEntryPayment ? 'Registration Received' : 'Your Spot is Reserved!'}</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, ${usesManualEntryPayment
            ? `we recorded your registration for <strong>${escapeEmailHtml(vars.eventName || 'Tournament')}</strong>.`
            : `your registration and payment for <strong>${escapeEmailHtml(vars.eventName || 'Tournament')}</strong> has been confirmed!`}
        </p>
        ${manualPaymentNoticeHtml}
        ${eventCardHtml}
        <p style="font-size: 13.5px; line-height: 1.6; color: #626861; margin-top: 24px; margin-bottom: 0;">
          Organisers will publish draws and schedules shortly. You will receive an immediate notification as soon as the bracket is live.
        </p>
      `;
      actionUrl = paymentMethod === 'external' && externalPaymentUrl ? externalPaymentUrl : (vars.eventUrl || `https://4mpadel.co.za/calendar`);
      actionLabel = paymentMethod === 'external' && externalPaymentUrl ? 'Complete Payment' : 'View Event Details';
      break;

    case 'org_applied':
      section = 'Organisations';
      subject = 'Organisation Application Received - 4M Padel 🏢';
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Application Under Review</h1>
        <p style="${emailStyles.body}">
          Thank you for applying to register <strong>${escapeEmailHtml(vars.orgName)}</strong> as an approved tournament host on 4M Padel.
        </p>
        <div style="${emailStyles.panel}">
          <p style="margin:0 0 8px;">${emailBadge('Pending review', 'warning')}</p>
          <p style="font-size: 13.5px; line-height: 1.6; color: #171a17; margin: 0;">
            Our administration panel is reviewing your application. This typically takes 24–48 hours.
          </p>
        </div>
        ${vars.createdLogin ? `
        <p style="font-size: 13.5px; line-height: 1.6; color: #171a17; margin-bottom: 16px;">
          Your organisation login has been created for <strong>${escapeEmailHtml(vars.contactEmail)}</strong>. Once approved, sign in with the email and password you set during registration to access your Organisation Dashboard.
        </p>
        ` : ''}
        <p style="font-size: 13.5px; line-height: 1.6; color: #626861; margin-bottom: 0;">
          You will receive another email as soon as your host account has been approved.
        </p>
      `;
      break;

    case 'admin_org_applied':
      section = 'Admin · Organisations';
      subject = `⚠️ Action Required: New Organisation Pending Review!`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">New Organisation Application</h1>
        <p style="${emailStyles.body}">
          A new host has applied to register an organisation. Review their credentials to approve or reject their portal access.
        </p>
        ${emailDetails('Application summary', [
          ['Organisation', escapeEmailHtml(vars.orgName)],
          ['Applicant', escapeEmailHtml(vars.creatorName)],
          ['Contact email', escapeEmailHtml(vars.contactEmail)],
          ['Contact phone', escapeEmailHtml(vars.contactPhone || 'N/A')],
        ])}
      `;
      actionUrl = 'https://4mpadel.co.za/admin';
      actionLabel = 'Open Admin Panel';
      break;

    case 'org_approved':
      section = 'Organisations';
      subject = 'Congratulations! Your Organisation is Approved! 🎉';
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Welcome to the Host Network!</h1>
        <p style="${emailStyles.body}">
          We are thrilled to inform you that your application for <strong>${escapeEmailHtml(vars.orgName)}</strong> has been <strong style="color: #27643f;">APPROVED</strong> by the SAPA Federation!
        </p>
        <p style="${emailStyles.body}">
          Your <strong>Organisation Dashboard</strong> is now unlocked. Sign in with your organisation contact email to create sanctioned tournaments, schedule match timelines, and manage live scorecards.
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/admin?tab=organisations&view=host';
      actionLabel = 'Open Organisation Dashboard';
      break;

    case 'org_rejected':
      section = 'Organisations';
      subject = 'Update on your Organisation Application';
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Application Feedback</h1>
        <p style="${emailStyles.body}">
          Thank you for applying to register <strong>${escapeEmailHtml(vars.orgName)}</strong>. Unfortunately, our administration team has declined your application at this time.
        </p>
        <div style="${emailStyles.alert}">
          <h2 style="${emailStyles.subheading}">Reviewer Notes</h2>
          <p style="font-size: 13.5px; line-height: 1.6; color: #752d26; margin: 0;">
            ${escapeEmailHtml(vars.notes || 'Please verify your contact details and club venue credentials before resubmitting.')}
          </p>
        </div>
        <p style="font-size: 14.5px; line-height: 1.7; color: #626861; margin-bottom: 0;">
          If you have resolved the items listed above, you can re-apply from the homepage via <strong>Register → Organisation</strong>.
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/';
      actionLabel = 'Re-apply Now';
      break;

    case 'club_applied':
      subject = 'Club Application Received - 4M Padel 🏟️';
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Application Under Review</h1>
        <p style="${emailStyles.body}">
          Thank you for applying to register <strong>${escapeEmailHtml(vars.clubName)}</strong> as a club on 4M Padel.
        </p>
        <div style="${emailStyles.panel}">
          <p style="margin:0 0 8px;">${emailBadge('Pending review', 'warning')}</p>
          <p style="font-size: 13.5px; line-height: 1.6; color: #171a17; margin: 0;">
            Our administration panel is reviewing your application. This typically takes 24–48 hours.
          </p>
        </div>
        <p style="font-size: 13.5px; line-height: 1.6; color: #626861; margin-bottom: 0;">
          You will receive another email as soon as your club has been approved. After approval you'll get a Club Dashboard in your account menu.
        </p>
      `;
      break;

    case 'admin_club_applied':
      section = 'Admin · Clubs';
      subject = `⚠️ Action Required: New Club Pending Review!`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">New Club Application</h1>
        <p style="${emailStyles.body}">
          A new club has applied to join the platform. Review the application to approve or reject the listing.
        </p>
        ${emailDetails('Application summary', [
          ['Club', escapeEmailHtml(vars.clubName)],
          ['Applicant', escapeEmailHtml(vars.creatorName)],
          ['Contact email', escapeEmailHtml(vars.contactEmail)],
          ['Contact phone', escapeEmailHtml(vars.contactPhone || 'N/A')],
        ])}
      `;
      actionUrl = 'https://4mpadel.co.za/admin?tab=clubs';
      actionLabel = 'Open Admin Panel';
      break;

    case 'club_approved':
      subject = 'Congratulations! Your Club is Approved! 🎉';
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Welcome to the Club Network!</h1>
        <p style="${emailStyles.body}">
          We are thrilled to inform you that <strong>${escapeEmailHtml(vars.clubName)}</strong> has been <strong style="color: #27643f;">APPROVED</strong> and is now live on 4M Padel!
        </p>
        <p style="${emailStyles.body}">
          Your <strong>Club Dashboard</strong> is now unlocked. Sign in with your club contact email to complete your public club page — courts, opening hours, gallery, sponsors and contacts.
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/admin?tab=clubs';
      actionLabel = 'Open Club Dashboard';
      break;

    case 'club_rejected':
      subject = 'Update on your Club Application';
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Application Feedback</h1>
        <p style="${emailStyles.body}">
          Thank you for applying to register <strong>${escapeEmailHtml(vars.clubName)}</strong>. Unfortunately, our administration team has declined your application at this time.
        </p>
        <div style="${emailStyles.alert}">
          <h2 style="${emailStyles.subheading}">Reviewer Notes</h2>
          <p style="font-size: 13.5px; line-height: 1.6; color: #752d26; margin: 0;">
            ${escapeEmailHtml(vars.notes || 'Please verify your contact details and club venue credentials before resubmitting.')}
          </p>
        </div>
        <p style="font-size: 14.5px; line-height: 1.7; color: #626861; margin-bottom: 0;">
          If you have resolved the items listed above, you can re-apply from the clubs page.
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/clubs';
      actionLabel = 'Re-apply Now';
      break;

    case 'club_member_added':
      subject = `You've been added to ${vars.clubName || 'a club'} on 4M Padel`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Club Dashboard Access</h1>
        <p style="${emailStyles.body}">
          You have been added as <strong>${escapeEmailHtml(vars.role || 'admin')}</strong> for <strong>${escapeEmailHtml(vars.clubName || 'a club')}</strong> on 4M Padel.
        </p>
        <p style="${emailStyles.body}">
          Sign in with this email to open your <strong>Club Dashboard</strong> — update the public club page, courts, hours, gallery, sponsors and contacts.
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/admin?tab=clubs';
      actionLabel = 'Open Club Dashboard';
      break;

    case 'club_claim_applied':
      subject = `Club claim received: ${vars.clubName || 'Club'} — pending review`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Club Claim Submitted</h1>
        <p style="${emailStyles.body}">
          Thanks <strong>${escapeEmailHtml(vars.creatorName || '')}</strong> — we received your club claim for <strong>${escapeEmailHtml(vars.clubName)}</strong>.
        </p>
        <p style="font-size: 14.5px; line-height: 1.7; color: #171a17; margin-bottom: 0;">
          A 4M admin will review your request. Once approved, you&apos;ll get Club Dashboard access for this club.
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/clubs';
      actionLabel = 'Browse Clubs';
      break;

    case 'club_claim_invite':
      subject = `You're invited to claim a club: ${vars.clubName || 'a club'} 🎾`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">You're Invited</h1>
        <p style="${emailStyles.body}">
          <strong>${escapeEmailHtml(vars.inviterName || 'A 4M Padel admin')}</strong> has invited you to claim
          <strong> ${escapeEmailHtml(vars.clubName || 'a club')}</strong>.
        </p>
        <p style="font-size: 14.5px; line-height: 1.7; color: #171a17; margin-bottom: 0;">
          Accept this club claim invite to become the club owner and unlock access to the <strong>Club Dashboard</strong>.
        </p>
      `;
      actionUrl = vars.accept_url || 'https://4mpadel.co.za/claim-club';
      actionLabel = 'Accept Club Claim Invite';
      break;

    case 'admin_club_claim_applied':
      section = 'Admin · Clubs';
      subject = `⚠️ Action Required: Club claim pending — ${vars.clubName || 'Club'}`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Club Claim Pending</h1>
        <p style="${emailStyles.body}">
          <strong>${escapeEmailHtml(vars.creatorName || 'Someone')}</strong> (${escapeEmailHtml(vars.contactEmail || '')}) requested ownership of <strong>${escapeEmailHtml(vars.clubName)}</strong>.
        </p>
        <div style="${emailStyles.notice}">
          <p style="font-size: 13px; color: #765a00; margin: 0;">Role: ${escapeEmailHtml(vars.role || '—')} · Phone: ${escapeEmailHtml(vars.contactPhone || '—')}</p>
        </div>
      `;
      actionUrl = 'https://4mpadel.co.za/admin?tab=clubs';
      actionLabel = 'Review Club Claims';
      break;

    case 'club_claim_approved':
      subject = `Club claim approved: ${vars.clubName || 'Club'} 🎉`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Club Claim Approved</h1>
        <p style="${emailStyles.body}">
          Great news — your club claim for <strong>${escapeEmailHtml(vars.clubName)}</strong> has been <strong style="color: #27643f;">APPROVED</strong>.
        </p>
        <p style="font-size: 14.5px; line-height: 1.7; color: #171a17; margin-bottom: 0;">
          Your <strong>Club Dashboard</strong> is now unlocked. Sign in with this email to manage the club page.
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/admin?tab=clubs';
      actionLabel = 'Open Club Dashboard';
      break;

    case 'club_claim_rejected':
      subject = `Update on your club claim: ${vars.clubName || 'Club'}`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Club Claim Not Approved</h1>
        <p style="${emailStyles.body}">
          Thanks for requesting access to <strong>${escapeEmailHtml(vars.clubName)}</strong>. Unfortunately this club claim was not approved at this time.
        </p>
        <div style="${emailStyles.alert}">
          <h2 style="${emailStyles.subheading}">Reviewer Notes</h2>
          <p style="font-size: 13.5px; line-height: 1.6; color: #752d26; margin: 0;">
            ${escapeEmailHtml(vars.notes || 'Please contact 4M Padel if you believe this was in error.')}
          </p>
        </div>
      `;
      actionUrl = 'https://4mpadel.co.za/clubs';
      actionLabel = 'Browse Clubs';
      break;

    case 'event_pending_sanction':
      section = 'Admin · Event approvals';
      subject = `🏆 Sanction Requested: ${vars.eventName || 'New Event'}`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Sanctioning Review Required</h1>
        <p style="${emailStyles.body}">
          The approved host club <strong>${escapeEmailHtml(vars.orgName)}</strong> has created a new tournament and requested official sanctioning status:
        </p>
        ${eventCardHtml}
      `;
      actionUrl = 'https://4mpadel.co.za/admin';
      actionLabel = 'Review Tournament';
      break;

    case 'event_sanctioned':
      section = 'Event approvals';
      subject = `Tournament Sanctioned & Live: ${vars.eventName}! 🏆`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Your Event is Live!</h1>
        <p style="${emailStyles.body}">
          Great news! The SAPA Federation has officially <strong style="color: #27643f;">SANCTIONED</strong> your event: <strong>${escapeEmailHtml(vars.eventName)}</strong>.
        </p>
        <p style="${emailStyles.body}">
          Your tournament is now live on the public Calendar and is fully open to accept player registrations and Paystack payments. Open your dashboard to monitor registered entries or configure seeds!
        </p>
        ${eventCardHtml}
      `;
      actionUrl = 'https://4mpadel.co.za/admin';
      actionLabel = 'Manage Event';
      break;

    case 'event_rejected':
      section = 'Event approvals';
      subject = `Sanction Update: ${vars.eventName}`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Sanction Status Update</h1>
        <p style="${emailStyles.body}">
          Our administration team has reviewed your tournament request for <strong>${escapeEmailHtml(vars.eventName)}</strong> and declined sanctioning status at this time.
        </p>
        <div style="${emailStyles.alert}">
          <h2 style="${emailStyles.subheading}">Reviewer Notes</h2>
          <p style="font-size: 13.5px; line-height: 1.6; color: #752d26; margin: 0;">
            ${escapeEmailHtml(vars.notes || 'Please adjust the schedule times or venue maps to prevent overlaps with other regional Gold tournaments.')}
          </p>
        </div>
        ${eventCardHtml}
      `;
      actionUrl = 'https://4mpadel.co.za/admin';
      actionLabel = 'Edit Event Details';
      break;

    case 'draws_ready':
      section = 'Draws and schedules';
      subject = `Draws Published: ${vars.eventName}! 🎾`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Draw Bracket Published!</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, the tournament draws and brackets for <strong>${escapeEmailHtml(vars.eventName)}</strong> are now live!
        </p>
        ${emailDetails('First match details', [
          ['Opponent', escapeEmailHtml(vars.opponentName || 'TBD')],
          ['Scheduled time', escapeEmailHtml(vars.scheduledTime || 'TBD')],
          ['Court assigned', escapeEmailHtml(vars.court || 'TBD')],
        ])}
        ${eventCardHtml}
      `;
      actionUrl = vars.eventUrl || 'https://4mpadel.co.za/calendar';
      actionLabel = 'View Live Bracket';
      break;

    case 'registration_pending_payment':
      section = 'Registrations';
      subject = `Complete payment: ${vars.eventName || 'Tournament'} — registration not confirmed`;
      contentHtml = vars.recipientRole === 'partner' ? `
        <h1 class="email-title" style="${emailStyles.title}">Registration Not Yet Confirmed</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, <strong>${escapeEmailHtml(vars.inviterName || 'Your partner')}</strong> has started registering you for <strong>${escapeEmailHtml(vars.eventName)}</strong>.
        </p>
        <div style="${emailStyles.notice}">
          <p style="font-size: 13.5px; line-height: 1.6; color: #765a00; margin: 0; font-weight: 600;">
            Your registration is <strong>not confirmed</strong> until payment is complete.
            ${vars.userPaysForPartner
              ? ` ${escapeEmailHtml(vars.inviterName || 'Your partner')} is paying for your entry — you will be confirmed once their payment of <strong>${escapeEmailHtml(vars.registrantAmountDue || vars.amountDue || 'the entry fee')}</strong> is successful.`
              : ` ${escapeEmailHtml(vars.inviterName || 'Your partner')} must complete their payment first. You will then receive a separate email with a link to pay your entry fee${vars.amountDue && vars.amountDue !== 'R 0.00' ? ` of <strong>${escapeEmailHtml(vars.amountDue)}</strong>` : ''}.`}
          </p>
        </div>
        ${manualPaymentNoticeHtml}
        ${eventCardHtml}
      ` : `
        <h1 class="email-title" style="${emailStyles.title}">Registration Not Yet Confirmed</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, you started registering for <strong>${escapeEmailHtml(vars.eventName)}</strong>.
          ${vars.partnerName ? ` Your partner <strong>${escapeEmailHtml(vars.partnerName)}</strong> has been notified.` : ''}
        </p>
        <div style="${emailStyles.notice}">
          <p style="font-size: 13.5px; line-height: 1.6; color: #765a00; margin: 0; font-weight: 600;">
            Your registration is <strong>not confirmed</strong> until payment of <strong>${escapeEmailHtml(vars.amountDue || 'your entry fee')}</strong> is complete. If you leave before paying, you will not be entered in the tournament.
          </p>
        </div>
        ${manualPaymentNoticeHtml}
        ${eventCardHtml}
      `;
      actionUrl = paymentMethod === 'external' && externalPaymentUrl ? externalPaymentUrl : (vars.payUrl || vars.eventUrl || 'https://4mpadel.co.za/calendar');
      actionLabel = paymentMethod === 'external' && externalPaymentUrl
        ? 'Complete Payment'
        : vars.recipientRole === 'partner' && !vars.userPaysForPartner
        ? 'View Event Details'
        : (vars.recipientRole === 'partner' ? 'View Event Details' : 'Complete Payment');
      break;

    case 'entry_comped':
      section = 'Registrations';
      subject = `Complimentary Entry Confirmed: ${vars.eventName || 'Tournament'}`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Your Entry Has Been Comped!</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, your entry for <strong>${escapeEmailHtml(vars.eventName || 'the tournament')}</strong>${vars.division ? ` in <strong>${escapeEmailHtml(vars.division)}</strong>` : ''} has been comped by 4M Padel.
          <br/>Your complimentary entry is confirmed. Your entry fee for this division has been waived, so no entry fee payment is required for this registration.
          <br/>We look forward to seeing you on court!
        </p>
        ${eventCardHtml}
      `;
      actionUrl = vars.eventUrl || 'https://4mpadel.co.za/calendar';
      actionLabel = 'View Event Details';
      break;

    case 'event_registration':
      section = 'Registrations';
      subject = usesManualEntryPayment && !vars.paid
        ? `Registration received — payment pending: ${vars.eventName || 'Tournament'}`
        : vars.paid
        ? `Registration Confirmed: ${vars.eventName || 'Tournament'}! ✅`
        : `You're Registered: ${vars.eventName || 'Tournament'}! 🎾`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">${vars.paid ? 'Registration Confirmed!' : 'Registration Received'}</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, ${vars.paid
            ? `your registration for <strong>${escapeEmailHtml(vars.eventName)}</strong> is now fully confirmed.`
            : `we have recorded your registration for <strong>${escapeEmailHtml(vars.eventName)}</strong>.`}
          ${!vars.paid && vars.amountDue && vars.amountDue !== 'R 0.00' ? `<br/>There is an outstanding entry fee balance of <strong style="color:#765a00;">${escapeEmailHtml(vars.amountDue)}</strong>. Your registration is not confirmed until payment is complete.` : ''}
        </p>
        ${!vars.paid ? manualPaymentNoticeHtml : ''}
        ${eventCardHtml}
      `;
      actionUrl = paymentMethod === 'external' && externalPaymentUrl
        ? externalPaymentUrl
        : (vars.payUrl || vars.eventUrl || 'https://4mpadel.co.za/calendar');
      actionLabel = paymentMethod === 'external' && externalPaymentUrl
        ? 'Complete Payment'
        : (!vars.paid && vars.amountDue && vars.amountDue !== 'R 0.00' && paymentMethod === 'platform' ? 'Pay Entry Fee' : 'View Event Details');
      break;

    case 'division_changed':
      section = 'Registrations';
      subject = `Division Updated: ${vars.eventName || 'Tournament'} 🔄`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Division Changed</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, your entry for <strong>${escapeEmailHtml(vars.eventName)}</strong> has been moved to a new division.${vars.paymentReviewRequired === true
            ? ' You can check your updated payment status in the event.'
            : vars.paid === true ? ' Your registration remains confirmed.' : ''}
        </p>
        ${emailDetails('Division change', [
          ['Previous division', escapeEmailHtml(vars.fromDivision || 'Previous')],
          ['New division', escapeEmailHtml(vars.toDivision || vars.division || 'New')],
        ])}
        ${vars.feeNote ? `<p style="font-size: 13.5px; line-height: 1.6; color: #171a17; margin-bottom: 24px;">${escapeEmailHtml(vars.feeNote)}</p>` : ''}
        ${eventCardHtml}
      `;
      actionUrl = vars.eventUrl || 'https://4mpadel.co.za/calendar';
      actionLabel = 'View Event Details';
      break;

    case 'partner_assigned':
      section = 'Registrations';
      subject = `You've been paired up: ${vars.eventName || 'Tournament'} 🎾`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">You Have a Partner!</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, you've been paired with <strong>${escapeEmailHtml(vars.partnerName || 'your partner')}</strong> for <strong>${escapeEmailHtml(vars.eventName)}</strong>${vars.division ? ` in the <strong>${escapeEmailHtml(vars.division)}</strong> division` : ''}. Your team is confirmed — both entries are paid and locked in. See you on court!
        </p>
        ${eventCardHtml}
      `;
      actionUrl = vars.eventUrl || 'https://4mpadel.co.za/calendar';
      actionLabel = 'View Event Details';
      break;

    case 'payment_confirmation':
      section = 'Payments';
      subject = `Payment Confirmed: ${vars.eventName || 'Tournament'} ✅`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Payment Received!</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, we've received your payment. Your registration is now fully confirmed. Thank you!
        </p>
        ${eventCardHtml}
        ${vars.lineItems ? `
        <div style="${emailStyles.panel}">
          <h2 style="${emailStyles.subheading}">Transaction Receipt</h2>
          <div style="font-size:14px;line-height:1.6;">${escapeEmailHtml(vars.lineItems).replace(/\r?\n/g, '<br>')}</div>
          <table width="100%" style="font-size: 13.5px; color: #171a17; border-collapse: collapse; margin-top: 16px; border-top: 1px solid #d8dcd5;">
            <tr>
              <td style="padding: 12px 0 0; color: #626861; font-weight: 600;">Total Paid:</td>
              <td align="right" style="padding: 12px 0 0; color: #27643f; font-weight: 900; font-size: 16px;">${escapeEmailHtml(vars.amount || 'R 0.00')}</td>
            </tr>
            ${vars.reference ? `
            <tr>
              <td style="padding: 6px 0 0; color: #626861;">Reference:</td>
              <td align="right" style="font-weight: 600; font-size: 11px; color: #626861; font-family: monospace;">${escapeEmailHtml(vars.reference)}</td>
            </tr>` : ''}
          </table>
        </div>
        ` : ''}
      `;
      actionUrl = vars.eventUrl || 'https://4mpadel.co.za/calendar';
      actionLabel = 'View Event Details';
      break;

    case 'partner_entry_paid':
      section = 'Payments';
      subject = vars.pendingPayment
        ? `You're entered: ${vars.eventName || 'Tournament'} 🎾`
        : `Entry paid: ${vars.eventName || 'Tournament'} ✅`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">${vars.pendingPayment ? "You've Been Entered!" : 'Your Entry is Confirmed!'}</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, <strong>${escapeEmailHtml(vars.payerName || 'Your partner')}</strong> has registered you for <strong>${escapeEmailHtml(vars.eventName)}</strong>
          ${vars.pendingPayment
            ? usesManualEntryPayment
              ? ` and will cover your entry fee via ${manualPaymentName}. The organiser will confirm the team after verifying payment.`
              : ' and will cover your entry fee. We will confirm your slot as soon as their transaction completes.'
            : ' and has paid your entry fee. Your spot in the division is fully secured.'}
        </p>
        ${vars.pendingPayment ? manualPaymentNoticeHtml : ''}
        ${eventCardHtml}
      `;
      actionUrl = vars.eventUrl || 'https://4mpadel.co.za/calendar';
      actionLabel = 'View Event Details';
      break;

    case 'division_cancelled':
    case 'event_cancelled': {
      const divisionCancelled = template === 'division_cancelled';
      subject = divisionCancelled ? `Division cancelled: ${vars.division} — ${vars.eventName || 'Tournament'}` : `Event cancelled: ${vars.eventName || 'Tournament'}`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">${divisionCancelled ? 'Division Cancelled' : 'Event Cancelled'}</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, <strong>${escapeEmailHtml(divisionCancelled ? vars.division : vars.eventName || 'the event')}</strong> has been cancelled.${divisionCancelled ? ' The other divisions in the event will continue as scheduled.' : ''}
          ${vars.division ? `Your entry in <strong>${escapeEmailHtml(vars.division)}</strong> has been withdrawn automatically.` : ''}
        </p>
        ${vars.cancellationReason ? `<p style="${emailStyles.body}"><strong>Reason:</strong> ${escapeEmailHtml(vars.cancellationReason)}</p>` : ''}
        <p style="${emailStyles.body}">
          ${vars.refundStatus === 'needs_attention' || String(vars.refundStatus || '').startsWith('skipped:')
            ? 'We could not confirm the refund automatically. The payment has been flagged for administrator review and support will follow up.'
            : vars.refundAmount
            ? `A refund of <strong style="color:#27643f;">${escapeEmailHtml(vars.refundAmount)}</strong> has been initiated to the original payment method. Refunds normally appear within 3–10 business days.`
            : 'If no payment was collected for your entry, no refund is required.'}
        </p>
      `;
      actionUrl = 'https://4mpadel.co.za/calendar';
      actionLabel = 'View Event Calendar';
      break;
    }

    case 'entry_withdrawn': {
      section = 'Registrations';
      const isPartnerRole = vars.recipientRole === 'partner';
      subject = isPartnerRole
        ? `${vars.withdrawnPlayerName || 'Your partner'} withdrew from ${vars.eventName || 'Tournament'}`
        : `Withdrawal confirmed: ${vars.eventName || 'Tournament'}`;

      let partnerPaid = vars.paid === true;
      let entryFee = Number(vars.entryFee || 0);

      if (isPartnerRole && vars.recipientEmail && eventId) {
        try {
          const { data: recipientReg } = await supabaseAdmin
            .from('event_registrations')
            .select('payment_status, division_id')
            .eq('event_id', eventId)
            .ilike('email', String(vars.recipientEmail))
            .eq('division', vars.division)
            .neq('status', 'withdrawn')
            .maybeSingle();

          if (recipientReg) {
            partnerPaid = recipientReg.payment_status === 'paid';
            if (recipientReg.division_id) {
              const { data: divRow } = await supabaseAdmin
                .from('tournament_divisions')
                .select('entry_fee')
                .eq('id', recipientReg.division_id)
                .maybeSingle();
              entryFee = Number(divRow?.entry_fee || entryFee);
            }
          }
        } catch (err) {
          console.error('Withdrawal email registration lookup failed:', err);
        }
      }

      const partnerCardVars = {
        division: vars.division,
        formerPartnerName: vars.withdrawnPlayerName,
        paid: partnerPaid,
        amount: partnerPaid && entryFee > 0 ? fmtR(entryFee) : (partnerPaid ? 'R 0' : undefined),
        amountDue: !partnerPaid && entryFee > 0 ? fmtR(entryFee) : undefined,
        payUrl: !partnerPaid && entryFee > 0 ? vars.eventUrl : undefined,
      };

      const partnerPaymentNote = partnerPaid
        ? 'Your entry fee is paid and your registration remains active.'
        : entryFee > 0
          ? `Your entry fee of <strong style="color:#765a00;">${fmtR(entryFee)}</strong> is still outstanding. Complete payment to secure your spot.`
          : 'Your registration for this division remains active.';

      contentHtml = isPartnerRole ? `
        <h1 class="email-title" style="${emailStyles.title}">Partner Withdrawal</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, <strong>${escapeEmailHtml(vars.withdrawnPlayerName || 'Your partner')}</strong> has withdrawn from <strong>${escapeEmailHtml(vars.eventName)}</strong> in the <strong>${escapeEmailHtml(vars.division || 'Open')}</strong> division.
        </p>
        <p style="${emailStyles.body}">
          Your registration for this division is still active. ${partnerPaymentNote} You can continue as a solo entry or register with a different partner if slots are available.
        </p>
        ${eventInfo ? generateEventCardHtml(eventInfo, partnerCardVars) : ''}
      ` : `
        <h1 class="email-title" style="${emailStyles.title}">Withdrawal Confirmed</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, you have successfully withdrawn from <strong>${escapeEmailHtml(vars.eventName)}</strong> in the <strong>${escapeEmailHtml(vars.division || 'Open')}</strong> division.
          ${vars.partnerName ? `<br/>Your partner <strong>${escapeEmailHtml(vars.partnerName)}</strong> has been notified. Their registration remains active.` : ''}
          ${vars.refundAmount ? `<br/>A refund of <strong style="color:#27643f;">${escapeEmailHtml(vars.refundAmount)}</strong> has been initiated and will appear on your statement within 3–10 business days.` : ''}
        </p>
        ${eventInfo ? generateEventCardHtml(eventInfo, {
          division: vars.division,
          partnerName: vars.partnerName,
          statusOverride: 'withdrawn',
        }) : ''}
      `;
      actionUrl = vars.eventUrl || 'https://4mpadel.co.za/calendar';
      actionLabel = isPartnerRole && !partnerPaid && entryFee > 0 ? 'Complete Payment' : 'View Event Calendar';
      break;
    }

    case 'entry_refunded':
      section = 'Payments';
      subject = `Refund Initiated: ${vars.eventName || 'Tournament'} ✅`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Refund Initiated</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, your entry fee of <strong style="color:#27643f;">${escapeEmailHtml(vars.amount || 'R 0.00')}</strong> for <strong>${escapeEmailHtml(vars.eventName)}</strong>${vars.division ? ` (${escapeEmailHtml(vars.division)})` : ''} has been refunded.
        </p>
        <p style="${emailStyles.body}">
          Refunds typically take 3–10 business days to appear on your statement, back to the original payment method.
        </p>
        ${eventInfo ? generateEventCardHtml(eventInfo, {
          division: vars.division,
          paid: true,
          amount: vars.amount,
          statusOverride: 'withdrawn',
        }) : ''}
        ${vars.reference ? emailDetails('Refund details', [
          ['Refunded', escapeEmailHtml(vars.amount || 'R 0.00')],
          ['Reference', escapeEmailHtml(vars.reference)],
        ]) : ''}
      `;
      actionUrl = vars.eventUrl || 'https://4mpadel.co.za/calendar';
      actionLabel = 'View Event Calendar';
      break;

    case 'organiser_payout_request':
      section = 'Admin · Finance';
      // Variables for this template are loaded from the private request RPC.
      // Never accept caller-supplied banking, recipient, event or amount fields.
      subject = `Manual payout requested: ${vars.eventName} — ${fmtR(vars.amountRequested)}`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Manual payout request</h1>
        <p style="color:#171a17;">${escapeEmailHtml(vars.organiserName)} requested a payout for ${escapeEmailHtml(vars.eventName)}.</p>
        ${emailDetails('Payout details', [
          ['Amount requested', fmtR(vars.amountRequested)],
          ['Request', escapeEmailHtml(vars.payoutRequestId)],
          ['Requested', escapeEmailHtml(vars.requestedAt)],
        ])}
        <p style="${emailStyles.body}">Review event reconciliation before paying. Open the event's finance panel or the organisation's settings to view the saved request and securely reveal its banking details. Payments are made manually.</p>
        <p style="${emailStyles.small}">Banking details are available only in the authenticated admin portal.</p>
      `;
      actionUrl = 'https://4mpadel.co.za/admin';
      actionLabel = 'Review manual payout';
      break;

    case 'partner_invite':
      section = 'Invitations';
      subject = `${vars.inviterName || 'Your partner'} invited you to ${vars.eventName || 'a tournament'}! 🎾`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">You've Been Invited!</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, <strong>${escapeEmailHtml(vars.inviterName || 'Your partner')}</strong> has invited you to register as their partner for <strong>${escapeEmailHtml(vars.eventName)}</strong> in the <strong>${escapeEmailHtml(vars.division || 'Open')}</strong> division.
        </p>
        <p style="${emailStyles.body}">
          ${usesManualEntryPayment
            ? `To secure your team's spot in the draw, complete your entry fee via ${manualPaymentName}. The organiser will confirm your entry after verifying payment.`
            : `To secure your team's spot in the draw, register and complete payment using the link below. Your registration is only confirmed once payment is successful.`}
        </p>
        ${manualPaymentNoticeHtml}
        ${eventCardHtml}
      `;
      actionUrl = paymentMethod === 'external' && externalPaymentUrl ? externalPaymentUrl : (vars.payUrl || 'https://4mpadel.co.za/calendar');
      actionLabel = paymentMethod === 'external' && externalPaymentUrl ? 'Complete Payment' : (paymentMethod === 'platform' ? 'Register and Pay' : 'View Event Details');
      break;

    case 'profile_invite': {
      section = 'Invitations';
      const searchedFor = vars.searchName ? ` (they searched for “${escapeEmailHtml(vars.searchName)}”)` : '';
      const divisionLine = vars.division
        ? `<p style="${emailStyles.body}">Division: <strong>${escapeEmailHtml(vars.division)}</strong></p>`
        : '';
      subject = `${vars.inviterName || 'A 4M Padel player'} invited you to join 4M Padel 🎾`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">You're Invited to 4M Padel!</h1>
        <p style="${emailStyles.body}">
          Hi there, <strong>${escapeEmailHtml(vars.inviterName || 'A 4M Padel player')}</strong> would like you as their partner for <strong>${escapeEmailHtml(vars.eventName || 'an upcoming tournament')}</strong>${searchedFor}.
        </p>
        ${divisionLine}
        <p style="${emailStyles.body}">
          To enter this event, you'll first need a free 4M Padel player profile. Registration takes just a few minutes — then you can view the event and complete your entry.
        </p>
        ${eventCardHtml}
        <p style="font-size: 13.5px; line-height: 1.6; color: #626861; margin-top: 24px; margin-bottom: 0;">
          Once your profile is created, visit the event page to register and link up with your partner.
        </p>
      `;
      actionUrl = vars.profileUrl || 'https://4mpadel.co.za/';
      actionLabel = 'Create Your Free Profile';
      break;
    }

    case 'payment_reminder_general':
      section = 'Payments';
      subject = `Payment Reminder: ${vars.eventName || 'Tournament'} — ${vars.daysLeft || ''} day${vars.daysLeft === 1 ? '' : 's'} left`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Complete Your Entry Payment</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, this is a friendly reminder that we have not received payment for your registration in <strong>${escapeEmailHtml(vars.eventName || 'Tournament')}</strong>.
        </p>
        <p style="${emailStyles.body}">
          Registration closes in about <strong style="color: #27643f;">${escapeEmailHtml(vars.daysLeft || 'a few')} day${vars.daysLeft === 1 ? '' : 's'}</strong>${vars.registrationClosesAt ? ` (${escapeEmailHtml(vars.registrationClosesAt)})` : ''}. ${usesManualEntryPayment ? `Complete ${manualPaymentName} so the organiser can verify your entry.` : 'Please pay now to keep your spot in the draw.'}
        </p>
        <p style="${emailStyles.body}">
          ${usesManualEntryPayment ? 'Your entry remains pending until the organiser marks the payment as received.' : 'Please secure your spot in the bracket by selecting the button below to pay your entry fee.'}
        </p>
        ${manualPaymentNoticeHtml}
        ${eventCardHtml}
      `;
      actionUrl = paymentMethod === 'external' && externalPaymentUrl ? externalPaymentUrl : (vars.payUrl || 'https://4mpadel.co.za/calendar');
      actionLabel = paymentMethod === 'external' && externalPaymentUrl ? 'Complete Payment' : (paymentMethod === 'platform' ? 'Pay Entry Fee' : 'View Event Details');
      break;

    case 'payment_reminder_deadline':
      section = 'Payments';
      subject = `⚠️ URGENT: Registration Closes Tomorrow for ${vars.eventName || 'Tournament'}!`;
      contentHtml = `
        <h1 class="email-title" style="${emailStyles.title}">Action Required: Deadline Closing!</h1>
        <p style="${emailStyles.body}">
          Hi ${escapeEmailHtml(vars.playerName || 'Player')}, registration for <strong>${escapeEmailHtml(vars.eventName || 'Tournament')}</strong> closes in about <strong style="color: #a33a30;">1 day</strong>${vars.registrationClosesAt ? ` (${escapeEmailHtml(vars.registrationClosesAt)})` : ''}!
        </p>
        <div style="${emailStyles.alert}">
          <p style="font-size: 13.5px; line-height: 1.6; color: #752d26; margin: 0; font-weight: 600;">
            ⚠️ Unpaid registrations will not be seeded or included in the final tournament draw brackets. ${usesManualEntryPayment ? `Complete ${manualPaymentName}; the organiser must then verify and mark your payment as received.` : 'To avoid being removed, please complete your payment immediately.'}
          </p>
        </div>
        ${manualPaymentNoticeHtml}
        ${eventCardHtml}
      `;
      actionUrl = paymentMethod === 'external' && externalPaymentUrl ? externalPaymentUrl : (vars.payUrl || 'https://4mpadel.co.za/calendar');
      actionLabel = paymentMethod === 'external' && externalPaymentUrl ? 'Complete Payment' : (paymentMethod === 'platform' ? 'Pay Entry Fee Now' : 'View Event Details');
      break;

    default:
      section = '';
      subject = vars.subject || 'Notification from 4M Padel';
      contentHtml = `<p style="font-size: 14.5px; line-height: 1.7; color: #171a17;">${vars.message || ''}</p>`;
  }

  const html = renderEmail({
    subject, section, title: section ? undefined : subject, contentHtml, actionUrl, actionLabel,
    footerHtml: 'Sent by 4M Padel on behalf of the South African Padel Association (SAPA).',
  });
  return { subject, html };
}

// ---------------------------------------------------------------------------
// Caller authorization
// ---------------------------------------------------------------------------
// This function is invoked from two different contexts:
//   1. Server-to-server (paystack-webhook, confirm-manual-payment, paystack-refund,
//      and local recovery scripts) — these already pass the service-role key as
//      the bearer token, so they're recognized and pass straight through.
//   2. The browser, via src/utils/emails.js — every logged-in player's own
//      session, for transactional templates (welcome, event_entry, partner_invite,
//      payment_confirmation, etc). These just need to be a real logged-in user.
// A small set of templates are only ever triggered from the admin panel
// (broadcast content is fully caller-controlled; the rest are org/event
// sanction notices) and additionally require the caller to be an admin.
const SUPER_ADMINS = ['bradein@dotsandcoms.co.za', 'brad@dotsandcoms.co.za', 'admin@4mpadel.co.za', 'markstillerman@gmail.com'];

const ADMIN_ONLY_TEMPLATES = new Set([
  'entry_comped',
  'org_approved',
  'org_rejected',
  'club_approved',
  'club_rejected',
  'club_member_added',
  'club_claim_invite',
  'club_claim_approved',
  'club_claim_rejected',
  'event_sanctioned',
  'event_rejected',
  'event_pending_sanction',
]);

// These fire from the public organisation (and similar) application forms —
// guests and logged-in applicants both need to send them. Do not put
// caller-controlled broadcast content here.
const PUBLIC_APPLICATION_TEMPLATES = new Set([
  'org_applied',
  'admin_org_applied',
  'club_applied',
  'admin_club_applied',
  'club_claim_applied',
  'admin_club_claim_applied',
]);

function isTrustedServiceCaller(authHeader: string | null): boolean {
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  return !!serviceKey && authHeader === `Bearer ${serviceKey}`;
}

function buildEmailCaller(authHeader: string) {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } },
  );
}

async function getAuthenticatedUser(authHeader: string) {
  const { data: { user }, error } = await buildEmailCaller(authHeader).auth.getUser();
  return error || !user ? null : user;
}

async function isAdminCaller(supabaseAdmin: ReturnType<typeof createClient>, email: string | undefined): Promise<boolean> {
  const emailLower = email?.toLowerCase();
  if (!emailLower) return false;
  if (SUPER_ADMINS.some((e) => e.toLowerCase() === emailLower)) return true;
  const { data } = await supabaseAdmin
    .from('admin_sidebar_permissions')
    .select('email')
    .ilike('email', emailLower)
    .maybeSingle();
  return !!data;
}

function stagingEmailDeliveryDisabled(projectUrl: string): boolean {
  // The deployment ID also identifies fictional tournament Staging through a custom gateway domain.
  const stagingProject = 'cefmzkwabdqqoagxhekc';
  return projectUrl.replace(/\/+$/, '') === `https://${stagingProject}.supabase.co`
    || Deno.env.get('DENO_DEPLOYMENT_ID')?.startsWith(stagingProject + '_') === true;
}

function renderHostDirectoryPartnerInvite(eventId: string, notice: {
  playerName: string; partnerName: string; eventName: string; division: string; amountCents: number; paymentToken: string;
}) {
  const title = 'Your partner invitation';
  const subject = `Partner invitation for ${notice.eventName.replace(/\s+/g, ' ').trim()}`;
  const amount = new Intl.NumberFormat('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(notice.amountCents / 100);
  const link = new URL(`/calendar/${eventId}`, 'https://4mpadel.co.za');
  link.searchParams.set('pay_token', notice.paymentToken);
  const registrationInstructions = notice.amountCents > 0
    ? `Review the entry and complete the <strong>R ${amount}</strong> entry fee to confirm your place.`
    : 'Open the invitation and complete your registration to confirm your place.';
  const content = `
    <p style="${emailStyles.body}">Hi ${escapeEmailHtml(notice.playerName)}, the organiser has added you as ${escapeEmailHtml(notice.partnerName)}’s
    partner for ${escapeEmailHtml(notice.eventName)} in ${escapeEmailHtml(notice.division)}.</p>
    <p style="${emailStyles.body}">${registrationInstructions}</p>`;
  return { subject, html: renderEmail({
    subject, title, section: 'Registrations', contentHtml: content, actionUrl: link.href,
    actionLabel: notice.amountCents > 0 ? 'Review and pay' : 'Open invitation',
  }) };
}

serve(async (req: Request) => {
  // Handle CORS Preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  let queueRowId: string | null = null;
  let supabaseAdmin: ReturnType<typeof createClient> | null = null;

  try {
    const projectUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const input = await req.json();
    const authHeader = req.headers.get('Authorization');
    if (input?.action === 'host_directory_partner_invite') {
      const headers = { ...corsHeaders, 'Cache-Control': 'no-store' };
      if (req.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405, headers });
      const user = authHeader && !isTrustedServiceCaller(authHeader) ? await getAuthenticatedUser(authHeader) : null;
      if (!user || !authHeader) return Response.json({ error: 'Sign in to check the partner invitation.' }, { status: 401, headers });
      const scope = hostDirectoryPartnerInviteScope(input, user.id, authHeader);
      if (!scope) return Response.json({ error: 'Choose the saved partner invitation.' }, { status: 400, headers });

      const deliveryDisabled = stagingEmailDeliveryDisabled(projectUrl);
      const liveProject = 'uzglrpbixubfijvjbtgz';
      const deliveryAllowed = !deliveryDisabled && (projectUrl.replace(/\/+$/, '') === `https://${liveProject}.supabase.co`
        || Deno.env.get('DENO_DEPLOYMENT_ID')?.startsWith(liveProject + '_') === true);
      const service = createClient(projectUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
      const sender = deliveryAllowed ? Deno.env.get('RESEND_VERIFIED_SENDER') || 'notifications.4mpadel.co.za' : '';
      const from = sender && sender.toLowerCase() !== 'onboarding@resend.dev'
        ? `4M Padel SA <${sender.includes('@') ? sender : `noreply@${sender}`}>`
        : '';
      const result = await sendHostDirectoryPartnerInvite({
        scope, service, from, deliveryDisabled, apiKey: from ? Deno.env.get('RESEND_API_KEY') : undefined,
        render: renderHostDirectoryPartnerInvite,
      });
      return Response.json(result.body ?? { error: 'The saved partner invitation could not be checked.' },
        { status: result.status, headers });
    }
    if (input?.action === 'host_division_move_notices') {
      const headers = { ...corsHeaders, 'Cache-Control': 'no-store' };
      if (req.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405, headers });
      const user = authHeader && !isTrustedServiceCaller(authHeader) ? await getAuthenticatedUser(authHeader) : null;
      if (!user) return Response.json({ error: 'Sign in to check the division-change emails.' }, { status: 401, headers });
      const scope = hostDivisionMoveNoticeScope(input, user.id);
      if (!scope) return Response.json({ error: 'Choose the saved division move.' }, { status: 400, headers });

      const deliveryDisabled = stagingEmailDeliveryDisabled(projectUrl);
      const service = createClient(projectUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
      const verifiedSender = deliveryDisabled ? '' : Deno.env.get('RESEND_VERIFIED_SENDER') || 'notifications.4mpadel.co.za';
      const from = verifiedSender && verifiedSender !== 'onboarding@resend.dev'
        ? `4M Padel SA <${verifiedSender.includes('@') ? verifiedSender : `noreply@${verifiedSender}`}>`
        : '';
      const result = await sendReviewedHostDivisionMoveNotices({
        scope, service, from, deliveryDisabled, apiKey: deliveryDisabled ? undefined : Deno.env.get('RESEND_API_KEY'),
      });
      return Response.json(result.body ?? { error: 'The saved division-change emails could not be checked.' },
        { status: result.status, headers });
    }

    const { action, broadcastRequestId, to: recipient, template } = input;
    let { variables, bcc } = input;
    let to = recipient;

    // Initialize Supabase Admin Client
    supabaseAdmin = createClient(projectUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const trustedService = isTrustedServiceCaller(authHeader);
    const isBroadcast = template === 'broadcast';
    const verifiedSender = Deno.env.get('RESEND_VERIFIED_SENDER') || 'notifications.4mpadel.co.za';
    if (action === 'broadcast_capability' || isBroadcast) {
      const caller = authHeader && !trustedService ? buildEmailCaller(authHeader) : null;
      const allowed = trustedService || await emailBroadcastAuthorized(caller, supabaseAdmin);
      if (!allowed) {
        return new Response(JSON.stringify({ error: 'Broadcast permission required' }), { status: 403, headers: corsHeaders });
      }
      if ((action === 'broadcast_capability' || broadcastRequestId !== undefined) && verifiedSender === 'onboarding@resend.dev') {
        return new Response(JSON.stringify({ error: 'Broadcast delivery requires a verified sender domain' }), { status: 503, headers: corsHeaders });
      }
      if (action === 'broadcast_capability') {
        return new Response(JSON.stringify({ version: broadcastCapability, batchSize: broadcastBatchSize }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      if (broadcastRequestId !== undefined) {
        if (!reviewedBroadcastBatch({ id: broadcastRequestId, to, bcc, subject: variables?.subject, message: variables?.message })) {
          return new Response(JSON.stringify({ error: 'A valid reviewed BCC broadcast batch is required' }), { status: 400, headers: corsHeaders });
        }
        bcc = bcc.map((address: string) => address.trim().toLowerCase());
      }
    }
    if (!to && !bcc) throw new Error('Missing recipient email (to or bcc)');
    if (!template) throw new Error('Missing email template identifier');

    // --- Authorization -------------------------------------------------
    // Trusted server-to-server callers (service-role key) skip straight
    // through. Public application templates (org apply confirmation + admin
    // notify) may be sent by guests with the anon key. Everything else
    // requires a logged-in user; admin-only templates additionally need
    // an admin caller.
    if (!trustedService && !isBroadcast) {
      const user = authHeader ? await getAuthenticatedUser(authHeader) : null;
      const isPublicApplication = PUBLIC_APPLICATION_TEMPLATES.has(template);

      if (!user && !isPublicApplication) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders });
      }
      if (user && ADMIN_ONLY_TEMPLATES.has(template)) {
        const admin = await isAdminCaller(supabaseAdmin, user.email);
        if (!admin) {
          return new Response(JSON.stringify({ error: 'Forbidden: admin-only template' }), { status: 403, headers: corsHeaders });
        }
      }
      if (!user && ADMIN_ONLY_TEMPLATES.has(template)) {
        return new Response(JSON.stringify({ error: 'Forbidden: admin-only template' }), { status: 403, headers: corsHeaders });
      }
    }
    // ---------------------------------------------------------------------

    if (!await registrationEmailAllowed(supabaseAdmin, template, variables, to)) {
      return new Response(JSON.stringify({ success: true, skipped: true, reason: 'awaiting_payment' }), { headers: corsHeaders });
    }

    if (template === 'organiser_payout_request') {
      const requestId = variables?.payoutRequestId;
      if (typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId)) {
        return new Response(JSON.stringify({ error: 'A saved payout request is required' }), { status: 400, headers: corsHeaders });
      }
      // Use the caller's JWT, never the service role, to enforce organisation,
      // requester and fresh-MFA checks in the same backend used by the UI.
      const caller = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
        global: { headers: { Authorization: authHeader || '' } }, auth: { persistSession: false },
      });
      const { data: request, error: requestError } = await caller.rpc('organisation_banking', {
        p_action: 'notification', p_data: { request_id: requestId },
      });
      if (requestError || !request) {
        return new Response(JSON.stringify({ error: 'Payout notification access denied' }), { status: 403, headers: corsHeaders });
      }
      variables = request;
      to = 'markstillerman@gmail.com';
      bcc = undefined;
    }

    if (stagingEmailDeliveryDisabled(projectUrl)) {
      return new Response(JSON.stringify({ success: true, skipped: true, reason: 'staging_delivery_disabled' }), { headers: corsHeaders });
    }

    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    if (!resendApiKey) {
      throw new Error('RESEND_API_KEY is not configured in Edge Function secrets');
    }

    // Make the primary recipient available to template logic (e.g. resolving the
    // registrant's partner from the database) without changing any caller.
    const emailVars = variables || {};
    if (!emailVars.recipientEmail) {
      const primaryTo = Array.isArray(to) ? to[0] : to;
      if (primaryTo) emailVars.recipientEmail = primaryTo;
    }

    // Render the email after looking up any linked event and entry details.
    const { subject, html } = await generateEmailBody(supabaseAdmin, template, emailVars);

    // Check if verified sender domain exists, otherwise fallback to custom domain
    const fromAddress = verifiedSender === 'onboarding@resend.dev' 
      ? '"4M Padel SA" <onboarding@resend.dev>' 
      : verifiedSender.includes('@')
        ? `"4M Padel SA" <${verifiedSender}>`
        : `"4M Padel SA" <noreply@${verifiedSender}>`;

    let finalTo = to ? (Array.isArray(to) ? to : [to]) : undefined;
    let finalBcc = bcc ? (Array.isArray(bcc) ? bcc : [bcc]) : undefined;
    
    let finalHtml = html;

    // Sandbox redirect logic: if using onboarding domain, redirect non-owner emails to brad@dotsandcoms.co.za
    const sandboxOwner = 'brad@dotsandcoms.co.za';
    if (verifiedSender === 'onboarding@resend.dev') {
      const allRecipients = [...(finalTo || []), ...(finalBcc || [])];
      const needsRedirect = allRecipients.some(email => email.toLowerCase() !== sandboxOwner.toLowerCase());
      if (needsRedirect) {
        const originalRecipients = allRecipients.join(', ');
        console.warn(`[SANDBOX REDIRECT] Redirecting test email from [${originalRecipients}] to owner [${sandboxOwner}] due to Resend sandbox limits.`);
        finalTo = [sandboxOwner];
        finalBcc = undefined; // clear bcc when redirecting to owner
        
        const sandboxBanner = `
          <div style="${emailStyles.notice}">
            ${emailBadge('Sandbox redirect', 'warning')}
            <p style="margin:8px 0 0;font-size:13px;line-height:1.55;">
              Originally addressed to <strong>${escapeEmailHtml(originalRecipients)}</strong>.
              This test message was redirected to <strong>${escapeEmailHtml(sandboxOwner)}</strong>.
            </p>
          </div>
        `;
        finalHtml = html.replace(emailContentMarker, () => sandboxBanner);
      }
    }

    // The queue is an internal audit trail. It is written here rather than by
    // the browser because email_queue is intentionally protected by RLS.
    const queuedRecipients = [...(Array.isArray(to) ? to : to ? [to] : []), ...(Array.isArray(bcc) ? bcc : bcc ? [bcc] : [])]
      .filter(Boolean)
      .join(', ');
    const { data: queueRow, error: queueError } = await supabaseAdmin
      .from('email_queue')
      .insert({
        recipient_email: queuedRecipients,
        subject,
        body_html: `Template: ${template} (queued for delivery)`,
        status: 'pending',
      })
      .select('id')
      .maybeSingle();
    if (queueError) {
      console.error('Email queue audit insert failed:', queueError.message);
    } else {
      queueRowId = (queueRow as { id?: string } | null)?.id ?? null;
    }

    console.info(`Dispatching Resend email template [${template}] to TO: ${finalTo?.join(', ') || 'none'} | BCC: ${finalBcc?.length || 0} recipients`);

    const payload: any = {
        from: fromAddress,
        subject: subject,
        html: finalHtml,
    };
    if (finalTo) payload.to = finalTo;
    if (finalBcc) {
        payload.bcc = finalBcc;
        if (!payload.to) {
            payload.to = [fromAddress]; // Mail it to ourselves, bcc everyone else
        }
    }

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
        ...(isBroadcast && broadcastRequestId ? { 'Idempotency-Key': `reviewed-email-broadcast/${broadcastRequestId}` } : {}),
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Resend API dispatch failed: ${errorText}`);
    }

    const responseData = await response.json();

    if (queueRowId) {
      const { error: queueUpdateError } = await supabaseAdmin
        .from('email_queue')
        .update({ status: 'sent', processed_at: new Date().toISOString() })
        .eq('id', queueRowId);
      if (queueUpdateError) {
        console.error('Email queue sent-status update failed:', queueUpdateError.message);
      }
    }

    return new Response(
      JSON.stringify({ success: true, messageId: responseData.id }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
    );

  } catch (error: any) {
    console.error('Edge Function Error:', error.message);
    if (queueRowId && supabaseAdmin) {
      const { error: queueUpdateError } = await supabaseAdmin
        .from('email_queue')
        .update({
          status: 'failed',
          error_message: error.message,
        })
        .eq('id', queueRowId);
      if (queueUpdateError) {
        console.error('Email queue failed-status update failed:', queueUpdateError.message);
      }
    }
    return new Response(
      JSON.stringify({ error: error.message }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400 }
    );
  }
});
