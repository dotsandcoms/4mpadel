import { emailLink, emailStyles, emailTheme, escapeEmailHtml, renderEmail } from '../_shared/email-layout.ts';

export type LicenseEmailDetails = {
  email: string;
  name: string;
  licenseNumber: string;
  season: number;
  startsOn: string;
  expiresOn: string;
  paymentConfirmedOn: string;
};

export type LicenseEmailPayload = {
  from: string;
  to: [string];
  subject: string;
  text: string;
  html: string;
};

const profileUrl = "https://4mpadel.co.za/profile";
const supportEmail = "info@4mpadel.co.za";
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const dateFormatter = new Intl.DateTimeFormat("en-ZA", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function formatDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Invalid licence email date");
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error("Invalid licence email date");
  }
  return dateFormatter.format(date);
}

export function licenseEmailSender(value: string) {
  const sender = value.trim();
  const address = sender.includes("@") ? sender : `noreply@${sender}`;
  if (!emailPattern.test(address) || /@(?:[^@]+\.)?resend\.dev$/i.test(address)) {
    throw new Error("A verified sender is required");
  }
  return `"4M Padel" <${address}>`;
}

function sapaLogoMarkup(value: string | null, projectUrl: string) {
  try {
    const url = new URL(value || "");
    if (
      url.protocol === "https:" && url.origin === new URL(projectUrl).origin && !url.username && !url.password &&
      /^\/storage\/v1\/object\/public\/profile-pics\/federations\/logos\/[A-Za-z0-9_.-]+$/.test(url.pathname)
    ) {
      return `<img class="licence-logo" src="${
        escapeEmailHtml(url.href)
      }" width="80" height="80" alt="South African Padel Association" style="display:block; border:0; border-radius:6px; background-color:#ffffff; color:#111521; font-size:9px;">`;
    }
  } catch { /* Use the text mark if the published image URL is unavailable. */ }
  return '<span style="display:inline-block; border-radius:6px; background:#fff; padding:10px; color:#172610; font-size:14px; font-weight:bold;">SAPA</span>';
}

export function annualLicenseEmail(
  details: LicenseEmailDetails,
  sender: string,
  logoUrl: string | null,
  projectUrl: string,
): LicenseEmailPayload {
  const { email, licenseNumber, season } = details;
  const name = details.name.trim().replace(/\s+/g, " ");
  if (
    email.length > 254 || !emailPattern.test(email) || !name || !/^4M-\d{6,}$/.test(licenseNumber) ||
    !Number.isInteger(season) || season < 2026 || season > 2200 ||
    details.expiresOn !== `${season}-12-31` || details.startsOn > details.expiresOn
  ) {
    throw new Error("Invalid annual licence details");
  }

  const firstName = name.split(" ")[0];
  const startsOn = formatDate(details.startsOn);
  const expiresOn = formatDate(details.expiresOn);
  const paidOn = formatDate(details.paymentConfirmedOn);
  const subject = `Your ${season} SAPA annual licence is confirmed`;
  const text = [
    "Your SAPA licence is confirmed",
    "",
    `Hi ${firstName}, thank you for buying your ${season} annual SAPA licence.`,
    "",
    `SAPA licence number: ${licenseNumber}`,
    `${name} · ${season} Full annual licence`,
    `Valid from: ${startsOn}`,
    `Expires on: ${expiresOn}`,
    `Payment confirmed on ${paidOn}`,
    "",
    "Your licence benefits",
    "Use these partner offers while your licence is active.",
    "Court Sport: 25% off. Enter your SAPA licence number at checkout. https://www.courtsport.co.za/",
    "Samir Salie Sports Performance: Discounted pricing. Call Samir on 067 994 3823 for rates.",
    "Little Tuscany Boutique Hotel: 30% off. Contact Brandon Weir-Smith on 084 444 9111 or marketing@littletuscany.co.za to book.",
    "",
    `View your 4M Padel profile: ${profileUrl}`,
    `Licence questions? Email ${supportEmail}.`,
  ].join("\n");
  const contentHtml = `
    <p style="${emailStyles.body}">Hi ${escapeEmailHtml(firstName)}, thank you for buying your ${season} annual SAPA licence.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#e6f1e9" style="border:1px solid #c4d8c9;">
      <tr><td style="padding:14px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td valign="top">
              <p style="margin:0 0 3px;color:#27643f;font-size:12px;font-weight:700;">SAPA licence number</p>
              <p style="margin:0 0 3px;color:${emailTheme.ink};font:700 24px/1.25 Consolas,'Courier New',monospace;overflow-wrap:anywhere;">${licenseNumber}</p>
              <p style="margin:0 0 12px;color:#385343;font-size:13px;line-height:19px;">${escapeEmailHtml(name)} · ${season} Full annual licence</p>
            </td>
            <td class="licence-logo-cell" width="80" align="right" valign="top" style="padding-left:8px;">${sapaLogoMarkup(logoUrl, projectUrl)}</td>
          </tr>
        </table>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #c4d8c9;">
          <tr>
            <td width="50%" valign="top" style="padding:9px 8px 0 0;">
              <p style="margin:0;color:#385343;font-size:12px;">Valid from</p>
              <p style="margin:0;color:${emailTheme.ink};font-size:14px;font-weight:700;">${startsOn}</p>
            </td>
            <td valign="top" style="padding-top:9px;">
              <p style="margin:0;color:#385343;font-size:12px;">Expires on</p>
              <p style="margin:0;color:${emailTheme.ink};font-size:14px;font-weight:700;">${expiresOn}</p>
            </td>
          </tr>
        </table>
      </td></tr>
    </table>
    <p style="${emailStyles.small}margin-top:8px;">Payment confirmed on ${paidOn}</p>
    <h2 style="${emailStyles.subheading}margin-top:22px;">Your licence benefits</h2>
    <p style="${emailStyles.body}">Use these partner offers while your licence is active.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid ${emailTheme.line};">
      <tr><td style="padding:11px 0;border-top:1px solid ${emailTheme.line};">
        <h3 style="${emailStyles.subheading}font-size:15px;margin-bottom:3px;">Court Sport</h3>
        <p style="${emailStyles.body}margin:0;"><strong>25% off.</strong> Enter your SAPA licence number at checkout.</p>
        ${emailLink('https://www.courtsport.co.za/', 'Shop Court Sport')}
      </td></tr>
      <tr><td style="padding:11px 0;border-top:1px solid ${emailTheme.line};">
        <h3 style="${emailStyles.subheading}font-size:15px;margin-bottom:3px;">Samir Salie Sports Performance</h3>
        <p style="${emailStyles.body}margin:0;"><strong>Discounted pricing.</strong> Contact Samir for rates.</p>
        ${emailLink('tel:+27679943823', 'Call Samir on 067 994 3823')}
      </td></tr>
      <tr><td style="padding:11px 0;border-top:1px solid ${emailTheme.line};">
        <h3 style="${emailStyles.subheading}font-size:15px;margin-bottom:3px;">Little Tuscany Boutique Hotel</h3>
        <p style="${emailStyles.body}margin:0;"><strong>30% off.</strong> Contact Brandon Weir-Smith to book.</p>
        ${emailLink('tel:+27844449111', 'Call Brandon on 084 444 9111')} · ${emailLink('mailto:marketing@littletuscany.co.za', 'Email Brandon')}
      </td></tr>
    </table>`;
  const html = renderEmail({
    subject, title: 'Your SAPA licence is confirmed', section: 'SAPA licences', contentHtml,
    preheader: 'Find your licence number, expiry date and partner offers inside.',
    actionUrl: profileUrl, actionLabel: 'View your 4M Padel profile',
    footerHtml: `Licence questions? Email ${emailLink(`mailto:${supportEmail}`, supportEmail)}.`,
  });
  return { from: licenseEmailSender(sender), to: [email], subject, text, html };
}
