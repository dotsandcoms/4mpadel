// New Admin surfaces and control radius, with the app’s dark green action colour.
export const emailTheme = {
  canvas: '#f4f5f2',
  surface: '#fbfcf9',
  panel: '#eef0eb',
  ink: '#171a17',
  muted: '#626861',
  line: '#d8dcd5',
  rail: '#171b18',
  accent: '#296100',
  onAccent: '#ffffff',
  radius: '6px',
  font: '-apple-system,BlinkMacSystemFont,"Segoe UI","Helvetica Neue",Arial,sans-serif',
};

const tones = {
  neutral: [emailTheme.panel, '#535b53'],
  positive: ['#e6f1e9', '#27643f'],
  warning: ['#f7f0d8', '#765a00'],
  danger: ['#f8e9e6', '#a33a30'],
  complimentary: ['#f0e8f8', '#7041a0'],
};

export const emailStyles = {
  title: `margin:0 0 14px;font-size:32px;line-height:37px;font-weight:750;letter-spacing:-0.8px;color:${emailTheme.ink};`,
  notice: `margin:16px 0;padding:14px 16px;background-color:#f7f0d8;border-left:3px solid #a7862d;color:${emailTheme.ink};`,
  alert: `margin:16px 0;padding:14px 16px;background-color:#f8e9e6;border-left:3px solid #a33a30;color:${emailTheme.ink};`,
  body: `margin:0 0 16px;color:${emailTheme.ink};font-size:15px;line-height:1.6;`,
  small: `margin:0 0 14px;color:${emailTheme.muted};font-size:13px;line-height:1.55;`,
  subheading: `margin:0 0 8px;color:${emailTheme.ink};font-size:17px;line-height:1.35;font-weight:700;`,
  link: `color:${emailTheme.accent};text-decoration:underline;font-weight:600;overflow-wrap:anywhere;`,
  panel: `margin:18px 0;padding:16px;background-color:${emailTheme.panel};border:1px solid ${emailTheme.line};`,
};

export function escapeEmailHtml(value: unknown) {
  return String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

const siteUrl = 'https://4mpadel.co.za';
export const emailContentMarker = '<!-- 4M email content -->';

function linkHref(value: string) {
  // Go's html/template resolves the Auth action URL when Supabase renders the message.
  if (value === '{{ .ConfirmationURL }}') return value;
  if (typeof value !== 'string') return '';
  const href = value.trim();
  if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')) return siteUrl + href;
  if (!/^(https?:\/\/|mailto:|tel:)/i.test(href)) return '';
  return href;
}

export function emailLink(url: string, label: string) {
  const href = linkHref(url);
  return href ? `<a href="${escapeEmailHtml(href)}" style="${emailStyles.link}">${escapeEmailHtml(label)}</a>`
    : escapeEmailHtml(label);
}

export function emailButton(url: string, label: string) {
  const href = linkHref(url);
  if (!href || !label) return '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 4px;">
    <tr><td bgcolor="${emailTheme.accent}" style="border:1px solid ${emailTheme.accent};border-radius:${emailTheme.radius};mso-padding-alt:12px 17px;">
      <a href="${escapeEmailHtml(href)}" style="display:inline-block;padding:12px 17px;color:${emailTheme.onAccent};font-size:14px;line-height:20px;font-weight:700;text-decoration:none;border-radius:${emailTheme.radius};mso-padding-alt:0;">${escapeEmailHtml(label)}</a>
    </td></tr>
  </table>`;
}

export function emailBadge(label: string, tone: keyof typeof tones = 'neutral') {
  const [background, text] = tones[tone];
  return `<span style="display:inline-block;background-color:${background};color:${text};font-size:12px;line-height:18px;font-weight:700;padding:2px 7px;border-radius:4px;">${escapeEmailHtml(label)}</span>`;
}

// Body markup and detail values are trusted HTML from the template. Callers escape field values.
export function emailDetails(title: string, rows: Array<[string, string]>) {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${emailTheme.surface}" style="margin:16px 0 20px;border:1px solid ${emailTheme.line};table-layout:fixed;">
    <colgroup><col width="36%"><col width="64%"></colgroup>
    <tr><td colspan="2" bgcolor="${emailTheme.panel}" style="padding:12px 14px;border-bottom:1px solid ${emailTheme.line};font-size:15px;line-height:20px;font-weight:700;overflow-wrap:anywhere;">${escapeEmailHtml(title)}</td></tr>
    ${rows.map(([label, value], index) => {
      const border = index < rows.length - 1 ? `border-bottom:1px solid ${emailTheme.line};` : '';
      return `<tr>
        <td width="36%" valign="top" style="${border}padding:9px 0 9px 14px;color:${emailTheme.muted};font-size:13px;line-height:20px;overflow-wrap:anywhere;">${escapeEmailHtml(label)}</td>
        <td valign="top" style="${border}padding:9px 14px;color:${emailTheme.ink};font-size:14px;line-height:20px;font-weight:600;overflow-wrap:anywhere;">${value}</td>
      </tr>`;
    }).join('')}
  </table>`;
}

type EmailLayout = {
  subject: string;
  title?: string;
  section?: string;
  contentHtml: string;
  actionUrl?: string;
  actionLabel?: string;
  footerHtml?: string;
  preheader?: string;
};

export function renderEmail({
  subject, title, section, contentHtml, actionUrl, actionLabel, footerHtml, preheader,
}: EmailLayout) {
  return `<!doctype html>
<html lang="en-ZA">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
  <title>${escapeEmailHtml(subject)}</title>
  <style>
    table { border-spacing:0; mso-table-lspace:0; mso-table-rspace:0; }
    img { border:0; max-width:100%; height:auto; -ms-interpolation-mode:bicubic; }
    @media only screen and (max-width:480px) {
      .email-page { padding:12px 10px 22px !important; }
      .email-gutter { padding-left:18px !important; padding-right:18px !important; }
      .email-title { font-size:26px !important; line-height:31px !important; }
      .email-section { font-size:11px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:${emailTheme.canvas};color:${emailTheme.ink};font-family:${emailTheme.font.replaceAll('"', "'")};-webkit-text-size-adjust:100%;">
  ${preheader ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeEmailHtml(preheader)}</div>` : ''}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${emailTheme.canvas}">
    <tr><td align="center" class="email-page" style="padding:32px 14px;">
      <!--[if mso]><table role="presentation" width="600" align="center"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${emailTheme.surface}" style="max-width:600px;border:1px solid ${emailTheme.line};">
        <tr><td bgcolor="${emailTheme.rail}" class="email-gutter" style="padding:15px 30px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td valign="middle"><a href="${siteUrl}" style="text-decoration:none;white-space:nowrap;"><strong style="font-size:25px;line-height:30px;font-weight:900;letter-spacing:-1px;color:#f1f4ef;">4M</strong> <span style="font-size:13px;font-weight:800;letter-spacing:1px;color:#f1f4ef;">PADEL</span></a></td>
              ${section ? `<td align="right" valign="middle" class="email-section" style="padding-left:10px;color:#d0d7cf;font-size:12px;line-height:18px;font-weight:600;">${escapeEmailHtml(section)}</td>` : ''}
            </tr>
          </table>
        </td></tr>
        <tr><td class="email-gutter" style="padding:25px 30px 26px;text-align:left;font-size:15px;line-height:1.6;overflow-wrap:anywhere;">
          ${emailContentMarker}
          ${title ? `<h1 class="email-title" style="${emailStyles.title}">${escapeEmailHtml(title)}</h1>` : ''}
          ${contentHtml}
          ${actionUrl && actionLabel ? emailButton(actionUrl, actionLabel) : ''}
        </td></tr>
        <tr><td class="email-gutter" bgcolor="${emailTheme.panel}" style="padding:13px 30px;border-top:1px solid ${emailTheme.line};color:${emailTheme.muted};font-size:12px;line-height:18px;text-align:left;">
          ${footerHtml ?? '4M Padel South Africa'}
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`;
}
