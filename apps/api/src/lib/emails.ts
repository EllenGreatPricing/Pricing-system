/** Client-facing emails whose wording the client has specified. Each returns a plain-text and an HTML body. */

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const TAGLINE = 'Building the Engine Behind Operational Excellence for Food Businesses';

const longDate = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * The message that carries a business's onboarding link (wording supplied by Ellen Great Consulting).
 * Where the engagement dates are set, they are stated under the link: the days given
 * for onboarding (counted from when the client starts) and the day results are scheduled.
 */
export function onboardingInvite(businessName: string, url: string, dates: { onboardingDays?: number | null; deliveryDueOn?: string | null } = {}) {
  const timeframe = [
    dates.onboardingDays ? `Onboarding period: ${dates.onboardingDays} ${dates.onboardingDays === 1 ? 'day' : 'days'}, counted from when you start` : null,
    dates.deliveryDueOn ? `Results scheduled for delivery by: ${longDate(dates.deliveryDueOn)}` : null,
  ].filter((l): l is string => !!l);
  const before = [
    'We are pleased to begin your food costing engagement with Ellen Great Consulting.',
    'To get started, please click the link below to access your personalised onboarding portal and provide the information required for your food costing and pricing assessment.',
  ];
  const after = [
    'Your food costing engagement will be completed within the agreed service timeframe. Kindly ensure that all required information is submitted within the specified onboarding period to enable us to proceed with the assessment and deliver your results as scheduled.',
    'You may save your progress and return to complete the onboarding whenever you are ready, provided all required information is submitted within the agreed timeframe.',
    'Please note that delays in submitting the required information may affect the delivery schedule and may result in additional charges where the delay extends the engagement or creates additional work. Any applicable charges or revised timelines will be communicated accordingly.',
    'We look forward to working with you.',
  ];

  const text = [
    `Hello ${businessName},`,
    ...before,
    `Start Your Onboarding: ${url}`,
    ...(timeframe.length ? [timeframe.join('\n')] : []),
    ...after,
    `Ellen Great Consulting\n${TAGLINE}`,
  ].join('\n\n');

  const p = (s: string) => `<p style="margin:0 0 16px;">${esc(s)}</p>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1b251f;max-width:600px;">
${p(`Hello ${businessName},`)}
${before.map(p).join('\n')}
<p style="margin:24px 0;"><a href="${esc(url)}" style="display:inline-block;background:#2f4136;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 24px;border-radius:6px;">Start Your Onboarding</a></p>
${timeframe.length ? `<p style="margin:0 0 16px;padding:12px 16px;background:#eef3ec;border-left:3px solid #2f4136;">${timeframe.map(esc).join('<br>')}</p>\n` : ''}${after.map(p).join('\n')}
<p style="margin:24px 0 0;"><strong>Ellen Great Consulting</strong><br><em>${esc(TAGLINE)}</em></p>
<p style="margin:16px 0 0;font-size:12px;color:#434f47;">If the button does not open, copy this address into your browser:<br><a href="${esc(url)}" style="color:#2f4136;">${esc(url)}</a></p>
</div>`;

  return { subject: 'Your food costing onboarding with Ellen Great Consulting', text, html };
}
