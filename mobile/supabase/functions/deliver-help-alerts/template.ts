import { emailDetails, emailStyles, escapeEmailHtml, renderEmail } from '../../../../supabase/functions/_shared/email-layout.ts';

export type SupportAlertJob = { id: string; leaseId: string; kind: 'new' | 'escalated'; requestId: string; reference: string; event: string | null; topic: string; payload: Record<string, unknown> | null };
export function supportSender(value: string) {
  const sender = value.trim();
  if (sender === 'onboarding@resend.dev' || !/^(?:[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@)?[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(sender)) throw new Error('A verified email sender is required');
  return `"4M Padel Support" <${sender.includes('@') ? sender : `noreply@${sender}`}>`;
}
export function supportAlertPayload(job: SupportAlertJob, sender: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(job.requestId)) throw new Error('Invalid ticket reference');
  const topic = ({ entry: 'Tournament or entry', payment: 'Payment or refund', profile: 'Profile, rankings or licence', problem: 'App problem', other: 'Other enquiry' } as Record<string, string>)[job.topic] || 'Help request';
  const event = job.event?.replace(/\s+/g, ' ').slice(0, 240) || 'No event linked';
  const reference = job.reference.replace(/[^A-Za-z0-9-]/g, '').slice(0, 30);
  const link = `https://4mpadel.co.za/admin?tab=event-mgmt&section=help&ticket=${job.requestId}`;
  const heading = job.kind === 'escalated' ? 'A help request needs 4M support' : 'New request for 4M support';
  const subject = `${heading} · ${reference}`;
  const details = emailDetails('Request details', [
    ['Ticket', escapeEmailHtml(reference)],
    ['Event', escapeEmailHtml(event)],
    ['Help type', escapeEmailHtml(topic)],
  ]);
  return {
    from: supportSender(sender), to: ['info@4mpadel.co.za'],
    subject,
    text: `${heading}\n\nTicket: ${reference}\nEvent: ${event}\nHelp type: ${topic}\n\nOpen the request: ${link}\n\nSign in and verify your authenticator to read the private conversation.`,
    html: renderEmail({
      subject, title: heading, section: 'Admin · Help requests',
      contentHtml: `${details}<p style="${emailStyles.small}">Sign in and verify your authenticator to read the private conversation.</p>`,
      actionUrl: link, actionLabel: 'Open help request',
    }),
  };
}
