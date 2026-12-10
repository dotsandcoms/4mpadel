import { emailLink, emailStyles, renderEmail } from '../functions/_shared/email-layout.ts';

// Draft bodies for the hosted Auth templates. Preserve the configured subjects
// and notification switches when applying a body update.
type AuthTemplate = {
  title: string;
  message: string;
  subject?: string;
  benefits?: readonly string[];
  action?: string;
  code?: boolean;
  notice?: string;
};

const accountTemplates: Record<string, AuthTemplate> = {
  confirmation: {
    title: 'Confirm your email address',
    subject: 'Confirm Your Signup',
    message: 'Confirm this address to finish setting up your 4M Padel account.',
    action: 'Confirm email address',
    notice: 'If you did not create a 4M Padel account, you can ignore this email.',
  },
  invite: {
    title: 'You’re invited to 4M Padel',
    message: 'Accept your invitation to finish setting up your 4M Padel account.',
    action: 'Accept invitation',
    notice: 'This invitation was sent from {{ .SiteURL }}. If you were not expecting it, you can ignore this email.',
  },
  magic_link: {
    title: 'Create your 4M Padel profile',
    message: 'Create your free player profile to register for tournaments and manage your account.',
    benefits: [
      'Register for tournaments and manage your entries.',
      'Track rankings, results and match history.',
      'Update your player, club and racket details.',
      'View payments and event history in one place.',
      'Accept club invitations and manage a club dashboard if invited.',
    ],
    action: 'Create my profile',
    notice: 'If you did not request this link, you can ignore this email.',
  },
  recovery: {
    title: 'Reset your password',
    subject: 'Reset Your Password',
    message: 'We received a request to reset the password for your 4M Padel account.',
    action: 'Reset password',
    notice: 'If you did not request a password reset, you can ignore this email.',
  },
  email_change: {
    title: 'Confirm your email address change',
    message: 'You requested to change your account email from <strong>{{ .Email }}</strong> to <strong>{{ .NewEmail }}</strong>. Open the confirmation link sent to each address to complete the change.',
    action: 'Confirm email change',
    notice: 'If you did not request this change, contact 4M Padel support.',
  },
  reauthentication: {
    title: 'Your verification code',
    subject: 'Confirm Reauthentication',
    message: 'Enter the code below in 4M Padel to verify your identity.',
    code: true,
    notice: 'Keep this code private. Only enter it in 4M Padel.',
  },
};

const securityTemplates: Record<string, AuthTemplate> = {
  password_changed_notification: {
    title: 'Your password was changed',
    message: 'The password for your 4M Padel account was recently changed.',
  },
  email_changed_notification: {
    title: 'Your email address was changed',
    message: 'The email address for your 4M Padel account was changed from <strong>{{ .OldEmail }}</strong> to <strong>{{ .Email }}</strong>.',
  },
  phone_changed_notification: {
    title: 'Your phone number was changed',
    message: 'The phone number for your 4M Padel account was changed from <strong>{{ .OldPhone }}</strong> to <strong>{{ .Phone }}</strong>.',
  },
  identity_linked_notification: {
    title: 'A sign-in method was added',
    message: 'Your <strong>{{ .Provider }}</strong> account was linked as a sign-in method on 4M Padel.',
  },
  identity_unlinked_notification: {
    title: 'A sign-in method was removed',
    message: 'Your <strong>{{ .Provider }}</strong> account was removed as a sign-in method on 4M Padel.',
  },
  mfa_factor_enrolled_notification: {
    title: 'A verification method was added',
    message: 'A new verification method (<strong>{{ .FactorType }}</strong>) was added to your 4M Padel account.',
  },
  mfa_factor_unenrolled_notification: {
    title: 'A verification method was removed',
    message: 'A verification method (<strong>{{ .FactorType }}</strong>) was removed from your 4M Padel account.',
  },
};

const support = emailLink('mailto:info@4mpadel.co.za', 'info@4mpadel.co.za');

export const authEmailTemplates = Object.fromEntries(
  Object.entries({ ...accountTemplates, ...securityTemplates }).map(([key, template]) => {
    const security = key.endsWith('_notification');
    const { title, subject = title, message, benefits, code, action, notice } = template;
    const contentHtml = `
      <p style="${emailStyles.body}">${message}</p>
      ${benefits ? `<ul style="padding-left:22px;${emailStyles.body}">${benefits.map(benefit =>
        `<li>${benefit}</li>`).join('')}</ul>` : ''}
      ${code ? `<div style="${emailStyles.panel}"><p style="margin:0;font-size:13px;">Verification code</p>
        <p style="margin:2px 0 0;font:700 26px/32px Consolas,'Courier New',monospace;letter-spacing:2px;">{{ .Token }}</p></div>` : ''}
      ${notice ? `<p style="${emailStyles.small}">${notice}</p>` : ''}
      ${security ? `<p style="${emailStyles.body}">If you did not make this change, contact 4M Padel support.</p>` : ''}`;
    const html = renderEmail({
      subject, title, section: security ? 'Account security' : 'Account access', contentHtml,
      actionUrl: action ? '{{ .ConfirmationURL }}' : undefined, actionLabel: action,
      footerHtml: `4M Padel support · ${support}`,
    });
    return [key, { subject, html }];
  }),
);
