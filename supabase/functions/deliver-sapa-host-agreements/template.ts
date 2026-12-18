import {
  emailButton, emailStyles, emailTheme, escapeEmailHtml as escape, renderEmail,
} from "../_shared/email-layout.ts";
import { emailPattern, verifiedSender } from "../_shared/email-jobs.ts";
import { agreementIntro, agreementTerms, agreementTitle } from "../_shared/sapa-host-agreement.js";

type HostDetails = {
  email: string;
  summary: { id: string; event: string; host: string; tier: string; start: string; end?: string | null };
};

const dates = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function hostAgreementEmail({ email, summary }: HostDetails, sender: string) {
  const name = summary.event.replace(/\s+/g, " ").trim();
  if (!emailPattern.test(email) || !/^[1-9]\d*$/.test(summary.id) || !name || !summary.host.trim()) {
    throw new Error("Invalid host invitation");
  }
  const date = dates.formatRange(new Date(summary.start), new Date(summary.end || summary.start)).replace(/\s*–\s*/g, "–");
  const subject = "SAPA host invitation | " + name;
  const actionUrl = "/admin/calendar?calendarEvent=" + summary.id;
  const actionLabel = "Review host agreement";
  const terms = agreementTerms.map(([heading, text], index) => `
    <tr>
      <td valign="top" width="30" style="padding:0 0 16px;color:${emailTheme.accent};font-size:15px;font-weight:700;">${index + 1}.</td>
      <td valign="top" style="padding:0 0 16px;">
        <strong style="font-size:15px;">${escape(heading)}</strong>
        <p style="${emailStyles.body}margin:3px 0 0;font-size:14px;">${escape(text)}</p>
      </td>
    </tr>`).join("");
  const contentHtml = `
    <p style="${emailStyles.body}">SAPA invites <strong>${escape(summary.host)}</strong> to host this tournament.</p>
    <p style="${emailStyles.panel}padding:12px 16px;border-radius:${emailTheme.radius};"><strong>${escape(date)}</strong> &nbsp;·&nbsp; ${escape(summary.tier)}</p>
    <p style="${emailStyles.body}">Sign in to 4M Admin and select <strong>${escape(summary.host)}</strong> to accept or decline the offer. The event can appear on the calendar while you review it. Registration requires your acceptance.</p>
    ${emailButton(actionUrl, actionLabel)}
    <div style="border-top:1px solid ${emailTheme.line};margin:26px 0 20px;padding-top:22px;">
      <h2 style="${emailStyles.subheading}font-size:20px;">${escape(agreementTitle)}</h2>
      <p style="${emailStyles.body}margin-bottom:0;">${escape(agreementIntro)}</p>
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="line-height:1.5;">${terms}</table>
    <p style="${emailStyles.small}margin:4px 0 0;">Only an authorised owner or admin of ${escape(summary.host)} can respond on its behalf.</p>`;
  const html = renderEmail({
    subject, section: "SAPA Pro Tour", title: name, contentHtml, actionUrl, actionLabel,
    preheader: `Invitation to host ${name} on ${date}. Review the agreement in 4M Admin.`,
    footerHtml: "Sent by 4M Padel on behalf of the South African Padel Association (SAPA).",
  });
  return { from: verifiedSender(sender), to: [email], subject, html };
}
