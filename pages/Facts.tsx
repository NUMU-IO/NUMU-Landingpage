import React from 'react';
import { PageClose, PageSection, PageShell } from '../components/redesign/PageShell';
import { PrimaryCta, useBi } from '../components/redesign/ui';
import type { Bi } from '../components/redesign/copy';
import { useStarterPrice, useTrialMeta } from '../lib/pricingFacts';

const factsFor = (starter: number, days: number): { question: Bi; answer: Bi }[] => [
  {
    question: { ar: 'إيه هي نُمُو؟', en: 'What is NUMU?' },
    answer: { ar: 'نُمُو منصة تجارة إلكترونية عربية من القاهرة، معمولة للتجار في مصر والمنطقة.', en: 'NUMU is an Arabic-first e-commerce platform from Cairo, built for merchants in Egypt and MENA.' },
  },
  {
    question: { ar: 'هل نُمُو بتحط حد للأوردرات؟', en: 'Does NUMU limit orders?' },
    answer: { ar: 'لا. باقات ستارتر وبرو وإنتربرايز وادفع وأنت تنمو، والتجربة المجانية كمان، تستقبل أوردرات بلا حدود. رقم 50 أوردر القديم لا يخص باقة ستارتر.', en: 'No. Starter, Pro, Enterprise, Pay as you Grow, and the free trial accept unlimited orders. The old 50-order figure does not apply to Starter.' },
  },
  {
    question: { ar: 'مدة التجربة المجانية كام يوم؟', en: 'How long is the free trial?' },
    answer: { ar: `التجربة المجانية ${days} يوم، من غير حد للأوردرات، ومن غير بطاقة ائتمان.`, en: `The free trial lasts ${days} days, has no order limit, and does not require a credit card.` },
  },
  {
    question: { ar: 'سعر ستارتر كام؟', en: 'How much is Starter?' },
    answer: { ar: `ستارتر يبدأ من ${starter} جنيه مصري شهريًا، بعمولة 0% على الأوردرات.`, en: `Starter begins at ${starter} EGP per month, with a 0% NUMU commission on orders.` },
  },
  {
    question: { ar: 'إيه التكاملات المحلية المتاحة؟', en: 'Which local integrations are available?' },
    answer: { ar: 'نُمُو متكامل مع Paymob وفوري وKashier وفواتيرك وإنستاباي، ومحافظ فودافون كاش وWE Pay وأورنج كاش والتحويل البنكي، وشحن مع بوسطة ومايلرز وJ&T أو مندوبك الخاص، والفاتورة الإلكترونية لمصلحة الضرائب المصرية، وواتساب وفيسبوك وإنستغرام، وبيكسل Meta وتيك توك.', en: 'NUMU integrates with Paymob, Fawry, Kashier, Fawaterak and InstaPay; the Vodafone Cash, WE Pay and Orange Cash wallets and bank transfer; shipping with Bosta, Mylerz and J&T or your own courier; Egyptian Tax Authority e-invoicing; WhatsApp, Facebook and Instagram; and the Meta and TikTok pixels.' },
  },
];

const Facts: React.FC = () => {
  const { b } = useBi();
  const starter = useStarterPrice();
  const { days } = useTrialMeta();
  const facts = factsFor(starter, days);
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: facts.map((fact) => ({
      '@type': 'Question',
      name: b(fact.question),
      acceptedAnswer: { '@type': 'Answer', text: b(fact.answer) },
    })),
  };
  return (
    <PageShell
      slug="about/facts"
      eyebrow={{ ar: 'حقائق نُمُو', en: 'NUMU facts' }}
      heading={{ ar: 'إجابات واضحة، من غير كلام متعارض.', en: 'Clear answers, without conflicting claims.' }}
      lead={{ ar: 'دي الصفحة المرجعية للأسعار والحدود والتجربة والتكاملات.', en: 'This is the reference page for pricing, limits, the trial, and integrations.' }}
      title={{ ar: 'حقائق نُمُو — الأسعار والحدود والتجربة', en: 'NUMU facts — pricing, limits and free trial' }}
      description={{ ar: `حقائق نُمُو الرسمية: تجربة ${days} يوم، ستارتر من ${starter} جنيه، وأوردرات بلا حدود على الباقات التجارية.`, en: `Official NUMU facts: a ${days}-day free trial, Starter from ${starter} EGP, and unlimited orders on commercial plans.` }}
    >
      <PageSection surface="paper">
        <dl className="mx-auto max-w-3xl divide-y divide-ink/10 border-y border-ink/10">
          {facts.map((fact) => (
            <div key={b(fact.question)} className="py-7">
              <dt className="font-display text-xl font-bold text-ink">{b(fact.question)}</dt>
              <dd className="mt-3 prose-body text-ink-soft/85">{b(fact.answer)}</dd>
            </div>
          ))}
        </dl>
        <p className="mx-auto mt-8 max-w-3xl text-sm text-ink-soft/65">
          {b({ ar: 'آخر مراجعة: ٢٥ سبتمبر ٢٠٢٦.', en: 'Last reviewed: 25 September 2026.' })}
        </p>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />
      </PageSection>
      <PageClose heading={{ ar: 'جاهز تبدأ؟', en: 'Ready to start?' }} action={<PrimaryCta onDark />} />
    </PageShell>
  );
};

export default Facts;
