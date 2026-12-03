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
const brandLogo = "https://4mpadel.co.za/images/4m-padel-event-management-logo.png";
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const dateFormatter = new Intl.DateTimeFormat("en-ZA", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );
}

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
        escapeHtml(url.href)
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
  const html = `<!doctype html>
<html lang="en-ZA">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
  <title>${subject}</title>
  <style>
    table { border-spacing: 0; mso-table-lspace: 0; mso-table-rspace: 0; }
    img { -ms-interpolation-mode: bicubic; }
    @media only screen and (max-width: 480px) {
      .page { padding: 16px 10px 24px !important; }
      .gutter { padding-left: 20px !important; padding-right: 20px !important; }
      .headline { font-size: 30px !important; line-height: 34px !important; }
      .credential { padding: 16px !important; }
      .licence-logo-cell { width: 64px !important; }
      .licence-logo { width: 64px !important; height: 64px !important; }
      .number { font-size: 24px !important; line-height: 30px !important; }
      .licence-date { font-size: 15px !important; }
    }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#090d16; color:#f7f9fc; font-family:Arial,Helvetica,sans-serif; -webkit-text-size-adjust:100%;">

  <div style="display:none; max-height:0; max-width:0; overflow:hidden; opacity:0; mso-hide:all;">Find your licence number, expiry date and partner offers inside.</div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#090d16">
    <tr>
      <td align="center" class="page" style="padding:24px 14px 32px;">
        <!--[if mso]><table role="presentation" width="600" align="center"><tr><td><![endif]-->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#111827" style="max-width:600px; border:1px solid #2a3548; border-top:4px solid #9ae900; border-radius:16px; overflow:hidden;">
          <tr>
            <td class="gutter" bgcolor="#111521" style="padding:16px 30px; border-bottom:1px solid #293547;">
              <img src="${brandLogo}" width="172" height="59" alt="4M Padel Event Management" style="display:block; border:0; color:#ffffff; font-size:14px;">
            </td>
          </tr>
          <tr>
            <td class="gutter" style="padding:26px 30px 21px; text-align:left;">
              <h1 class="headline" style="margin:0 0 11px; color:#f7f9fc; font-size:35px; line-height:40px; letter-spacing:-0.9px; font-weight:bold;">Your SAPA licence is confirmed</h1>
              <p style="margin:0; color:#c9d3e3; font-size:15px; line-height:23px;">Hi ${
    escapeHtml(firstName)
  }, thank you for buying your ${season} annual SAPA licence.</p>
            </td>
          </tr>
          <tr>
            <td class="gutter" style="padding:0 30px; text-align:left;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#e8f5d7" style="border-radius:11px; color:#172610;">
                <tr>
                  <td class="credential" style="padding:18px 20px 16px;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                      <tr>
                        <td align="left" valign="top">
                          <p style="margin:0 0 3px; color:#3b532e; font-size:12px; line-height:18px; font-weight:bold;">SAPA licence number</p>
                          <p class="number" style="margin:0 0 2px; color:#172610; font-family:Consolas,'Courier New',monospace; font-size:30px; line-height:35px; font-weight:bold; letter-spacing:1px;">${licenseNumber}</p>
                          <p style="margin:0 0 13px; color:#3b532e; font-size:13px; line-height:19px;">${
    escapeHtml(name)
  } &middot; ${season} Full annual licence</p>
                        </td>
                        <td class="licence-logo-cell" width="80" align="right" valign="top" style="padding-left:12px;">
                          ${sapaLogoMarkup(logoUrl, projectUrl)}
                        </td>
                      </tr>
                    </table>
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #bdcfae;">
                      <tr>
                        <td width="48%" valign="top" style="padding-top:11px; padding-right:7px;">
                          <p style="margin:0 0 2px; color:#3b532e; font-size:12px; line-height:17px;">Valid from</p>
                          <p class="licence-date" style="margin:0; color:#172610; font-size:16px; line-height:21px; font-weight:bold;">${startsOn}</p>
                        </td>
                        <td width="52%" valign="top" style="padding-top:11px;">
                          <p style="margin:0 0 2px; color:#3b532e; font-size:12px; line-height:17px;">Expires on</p>
                          <p class="licence-date" style="margin:0; color:#172610; font-size:16px; line-height:21px; font-weight:bold;">${expiresOn}</p>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
              <p style="margin:9px 0 0; color:#aebbcf; font-size:12px; line-height:19px;">Payment confirmed on ${paidOn}</p>
            </td>
          </tr>
          <tr>
            <td class="gutter" style="padding:22px 30px 0; text-align:left;">
              <h2 style="margin:0 0 4px; color:#f7f9fc; font-size:22px; font-weight:bold; line-height:27px;">Your licence benefits</h2>
              <p style="margin:0 0 13px; color:#c9d3e3; font-size:14px; line-height:21px;">Use these partner offers while your licence is active.</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding:12px 0; border-top:1px solid #2c3a4d;">
                    <h3 style="margin:0 0 3px; color:#f7f9fc; font-size:15px; line-height:20px;">Court Sport</h3>
                    <p style="margin:0; color:#c9d3e3; font-size:14px; line-height:21px;"><strong style="color:#c2f77c;">25% off.</strong> Enter your SAPA licence number at checkout.</p>
                    <a href="https://www.courtsport.co.za/" style="display:inline-block; margin-top:3px; color:#d9edff; font-size:13px; line-height:20px; text-decoration:underline;">Shop Court Sport</a>
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 0; border-top:1px solid #2c3a4d;">
                    <h3 style="margin:0 0 3px; color:#f7f9fc; font-size:15px; line-height:20px;">Samir Salie Sports Performance</h3>
                    <p style="margin:0; color:#c9d3e3; font-size:14px; line-height:21px;"><strong style="color:#c2f77c;">Discounted pricing.</strong> Contact Samir for rates.</p>
                    <a href="tel:+27679943823" style="display:inline-block; margin-top:3px; color:#d9edff; font-size:13px; line-height:20px; text-decoration:underline;">Call Samir on 067 994 3823</a>
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 0; border-top:1px solid #2c3a4d; border-bottom:1px solid #2c3a4d;">
                    <h3 style="margin:0 0 3px; color:#f7f9fc; font-size:15px; line-height:20px;">Little Tuscany Boutique Hotel</h3>
                    <p style="margin:0; color:#c9d3e3; font-size:14px; line-height:21px;"><strong style="color:#c2f77c;">30% off.</strong> Contact Brandon Weir-Smith to book.</p>
                    <a href="tel:+27844449111" style="display:inline-block; margin-top:3px; margin-right:11px; color:#d9edff; font-size:13px; line-height:20px; text-decoration:underline;">Call Brandon on 084 444 9111</a>
                    <a href="mailto:marketing@littletuscany.co.za" style="display:inline-block; margin-top:3px; color:#d9edff; font-size:13px; line-height:20px; text-decoration:underline;">Email Brandon</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="gutter" style="padding:19px 30px 22px; text-align:left;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td bgcolor="#9ae900" style="border-radius:8px; mso-padding-alt:12px 16px;">
                    <a href="${profileUrl}" style="display:inline-block; padding:12px 16px; color:#172610; font-size:14px; font-weight:bold; line-height:20px; text-decoration:none; mso-padding-alt:0;">View your 4M Padel profile</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="gutter" bgcolor="#0c1220" style="padding:14px 30px 16px; border-top:1px solid #293547; text-align:left;">
              <p style="margin:0 0 4px; color:#c9d3e3; font-size:13px; line-height:20px;">Licence questions? Email <a href="mailto:${supportEmail}" style="color:#d9edff; text-decoration:underline;">${supportEmail}</a>.</p>
            </td>
          </tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
  return { from: licenseEmailSender(sender), to: [email], subject, text, html };
}
