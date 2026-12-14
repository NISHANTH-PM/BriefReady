import type { SampleInput } from '../types/brief';

export const SAMPLE_INPUTS: SampleInput[] = [
  {
    id: 'vague-chat',
    title: 'Vague Website Chat',
    subtitle: 'Short WhatsApp-style ask full of subjective words',
    text: 'Hey! Can you build a modern website quickly? Needs to look clean and work on phones. Let me know cost.',
    sampleReply:
      'We need Home, Services, and Contact pages by November 15. Budget is $2,500, and our team will provide the copy and photos. Clean means minimal text with lots of whitespace like stripe.com.',
  },
  {
    id: 'agency-email',
    title: 'Detailed Agency Email',
    subtitle: 'Structured inquiry with dates, scope, and a few blind spots',
    text: `Hi team,

We're launching our specialty coffee roastery "Roast & Co." in Portland and need a 5-page Shopify storefront with a monthly subscription flow and an About Us story page.

Our target launch is October 18 so we're live before the holiday market. Budget is capped at $4,500, and our internal designer will supply Figma files and product photos by next Tuesday.

We want it to feel premium and load fast on mobile. Can you share next steps soon?

Best,
Maya Lin
Operations Lead, Roast & Co.`,
    sampleReply:
      'Figma files arrive October 10. Pages should load under 1.8 seconds. Maya Lin approves the final site, and Recharge fees are separate from the $4,500 budget.',
  },
  {
    id: 'contradictory',
    title: 'Contradictory Request',
    subtitle: 'Tiny budget + tight deadline vs. enterprise feature list',
    text: 'We need a super simple 1-page MVP by Friday, with full custom e-commerce, multi-vendor dashboards, AI recommendations, and enterprise SSO. Budget is tight ($500 max) so keep it minimal.',
    sampleReply:
      'Not $500, make it $3,500 and let us target November 30 instead of Friday. Start with a 3-page landing site with checkout only, and Maya Lin will sign off on the final build.',
  },
];
