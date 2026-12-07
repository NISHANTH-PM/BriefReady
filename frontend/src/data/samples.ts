import type { SampleInput } from '../types/brief';

export const SAMPLE_INPUTS: SampleInput[] = [
  {
    id: 'vague-chat',
    title: 'Vague Website Chat',
    subtitle: 'Short WhatsApp-style ask full of subjective words',
    text: 'Hey! Can you build a modern website quickly? Needs to look clean and work on phones. Let me know cost.',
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
  },
  {
    id: 'contradictory',
    title: 'Contradictory Request',
    subtitle: 'Tiny budget + tight deadline vs. enterprise feature list',
    text: 'We need a super simple 1-page MVP by Friday, with full custom e-commerce, multi-vendor dashboards, AI recommendations, and enterprise SSO. Budget is tight ($500 max) so keep it minimal.',
  },
];
