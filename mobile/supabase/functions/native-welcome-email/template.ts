import { emailStyles, emailTheme, renderEmail } from '../../../../supabase/functions/_shared/email-layout.ts';

export function welcomePayload(email: string, name: string, sender: string) {
  const features = [
    ['Find your next tournament', 'Discover local events and register yourself and your partner from the app.'],
    ['Keep payments in one place', 'Pay for tournament entries and track your entry status and outstanding balances.'],
    ['Follow local heroes and global stars', 'Build one follow list with local 4M players and international pros. Explore player profiles and rankings.'],
    ['Stay close to the action', 'Keep up with local events and international tours, see upcoming action and add events to your calendar.'],
  ];
  const from = sender.includes('@') ? sender : `noreply@${sender}`;
  const greeting = `Welcome to 4M Padel, ${name.trim().split(/\s+/)[0] || 'Player'}!`;
  const subject = 'Your 4M Padel profile is ready 🎾';
  const contentHtml = `
    <p style="${emailStyles.body}">Your player profile is ready. Your next match, your favourite players and your padel community are all in one place.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid ${emailTheme.line};">
      ${features.map(([title, body]) => `<tr><td style="padding:12px 0;border-top:1px solid ${emailTheme.line};">
        <h2 style="${emailStyles.subheading}margin-bottom:3px;">${title}</h2>
        <p style="${emailStyles.body}margin:0;">${body}</p>
      </td></tr>`).join('')}
    </table>
    <p style="${emailStyles.body}margin:15px 0 0;">See you on court,<br>The 4M Padel team</p>`;
  return {
    from: `4M Padel SA <${from}>`, to: [email], subject,
    text: `${greeting}\n\nYour player profile is ready. Here’s what you can do in the app:\n\n${features.map(([title, body]) => `${title}\n${body}`).join('\n\n')}\n\nOpen the 4M Padel app to get started.\nhttps://4mpadel.com\n\nSee you on court,\nThe 4M Padel team`,
    html: renderEmail({
      subject, title: greeting, section: 'Player profile', contentHtml,
      actionUrl: 'https://4mpadel.com', actionLabel: 'Visit 4M Padel',
    }),
  };
}
