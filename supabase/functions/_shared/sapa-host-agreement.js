// Shared by the signed-in review and the transactional email. Changing the
// agreement requires a new approved digest in the decision migration.
export const agreementTitle = 'SAPA Pro Tour Host Organiser Agreement';
export const agreementIntro = 'On behalf of the host organisation, we accept the offer to host this event and agree to the following:';
export const agreementTerms = [
  ['Professional standards',
    'We will deliver the event to a professional standard, uphold the name and reputation of SAPA at all times, and work with the relevant SAPA committees to ensure the event is properly organised.'],
  ['Financial responsibility',
    'All profits, losses, costs and financial obligations relating to the event will be for the host organiser’s account.'],
  ['Prizes and prize money',
    'All prizes and prize money, including a clear breakdown by division and finishing position, must be published on the event card well in advance of the event.'],
  ['Player eligibility and payment',
    'The organiser will ensure that, by the registration closing date, every participating player has paid the required entry fee and holds the relevant valid SAPA licence applicable to the event.'],
  ['Tournament draws',
    'SAPA and/or 4M Padel will create the draws for all SAPA Pro Tour divisions directly after registration closes.'],
  ['Match scheduling and communication',
    'The organiser is responsible for creating the match schedule and communicating match times and all relevant event information to players.'],
  ['Tournament balls',
    'The organiser must supply suitable padel balls for the event.'],
  ['Score entry and accuracy',
    'The organiser is responsible for ensuring that all match scores are entered into the 4M Padel system directly after each match. All results must be processed accurately and timeously.'],
  ['Ranking points',
    'Official SAPA ranking points will be awarded according to each player’s final tournament position and the applicable SAPA ranking rules.'],
  ['SAPA branding',
    'SAPA may display its branding at the event, and the organiser will provide reasonable assistance with its placement and display.'],
  ['Streaming',
    'AI Sport Africa is the official streaming partner for SAPA-sanctioned events. The organiser agrees to cooperate with AI Sport Africa and provide the access and reasonable support required for event streaming.'],
  ['Photography',
    'The organiser will arrange for a photographer to be present at the event. Clear photographs of the winners in every division must also be taken.'],
  ['Delivery and use of photographs',
    'All event photographs must be supplied to 4M Padel within seven days after the event. The photographs may be displayed on the 4M Padel app and used by SAPA and 4M Padel for future promotion and advertising.'],
  ['Event promotion',
    'SAPA and 4M Padel may advertise and promote the event through their websites, apps, social media channels and other marketing platforms.'],
];
export const agreementConfirmation = 'I confirm that I am authorised to accept this offer on behalf of the host organisation. The organisation accepts these hosting requirements and agrees to comply with all applicable SAPA tournament rules and instructions.';

export const agreementText = [
  agreementTitle, agreementIntro,
  ...agreementTerms.map(([title, body], index) => `${index + 1}. ${title}\n${body}`),
  agreementConfirmation,
].join('\n\n');
