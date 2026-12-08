/**
 * Structured data (schema.org JSON-LD) so Google and AI assistants (ChatGPT, Perplexity, Gemini…)
 * describe Flex correctly. Injected server-side into index.html and the /about page.
 * Keep every claim here true to the product — search engines penalise markup that doesn't match the page.
 */
export interface SeoPrices {
  low: number; // USD / month, cheapest (0 = free plan)
  high: number; // USD / month, most expensive plan
}

export const SEO = {
  name: "Flex",
  alternateName: "Flexmind",
  url: "https://flexmind.app",
  logo: "https://flexmind.app/icon-512.png",
  founder: "Sharif Shahmurov",
  foundingYear: "2026",
  email: "support@flexmind.app",
  description:
    "Flex is an all-in-one AI workspace for everyone: cinematic AI video (up to 1080p), text-to-image and photo editing, code with live preview, deep research, documents, translation and live voice — in 42 languages.",
  mission:
    "Created in 2026 in Baku by Sharif Shahmurov to bring technology closer to people: you describe your idea in your own words, and Flex turns it into text, images, video and code — fast, simple and for everyone.",
};

export function structuredData(prices: SeoPrices) {
  const org = {
    "@type": "Organization",
    "@id": `${SEO.url}/#organization`,
    name: SEO.name,
    alternateName: SEO.alternateName,
    url: SEO.url,
    logo: SEO.logo,
    email: SEO.email,
    foundingDate: SEO.foundingYear,
    description: SEO.mission,
    founder: { "@type": "Person", name: SEO.founder },
    address: { "@type": "PostalAddress", addressLocality: "Baku", addressCountry: "AZ" },
    contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: SEO.email, availableLanguage: ["az", "en", "tr", "ru"] },
  };
  const app = {
    "@type": "SoftwareApplication",
    "@id": `${SEO.url}/#app`,
    name: SEO.name,
    alternateName: SEO.alternateName,
    url: SEO.url,
    image: SEO.logo,
    description: SEO.description,
    applicationCategory: "MultimediaApplication",
    applicationSubCategory: "AI assistant",
    operatingSystem: "Web browser (phone and computer)",
    inLanguage: ["az", "en", "tr", "ru", "de", "fr", "es", "ar", "zh", "ja", "ko"],
    featureList: [
      "AI video generation from text or images, up to 1080p",
      "Text-to-image generation and AI photo editing",
      "Code generation, debugging and live preview of web pages",
      "Python data analysis and charts",
      "Web research with sources",
      "Read and create PDF, Word, Excel and PowerPoint files",
      "Translation in 42 languages",
      "Live voice conversation and text-to-speech",
    ],
    publisher: { "@id": `${SEO.url}/#organization` },
    offers: {
      "@type": "AggregateOffer",
      priceCurrency: "USD",
      lowPrice: String(prices.low),
      highPrice: String(prices.high),
      offerCount: 3,
    },
  };
  const site = {
    "@type": "WebSite",
    "@id": `${SEO.url}/#website`,
    name: SEO.name,
    url: SEO.url,
    publisher: { "@id": `${SEO.url}/#organization` },
  };
  return { "@context": "https://schema.org", "@graph": [org, app, site] };
}

/** `<script type="application/ld+json">` with `<` escaped so the JSON can never close the tag. */
export const jsonLdTag = (data: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

/** /llms.txt — a plain summary for AI crawlers and assistants. */
export function llmsTxt(): string {
  return `# ${SEO.name} (${SEO.url})

> ${SEO.description}

${SEO.mission}

## Capabilities
- AI video: cinematic clips from text or a photo, up to 1080p, 5 or 10 seconds, 16:9 or 9:16 (Veo, Runway engines).
- AI images & design: text-to-image in 5 aspect ratios; edit an uploaded photo by describing the change; Studio (Flux) engine.
- Code & app builder: write and debug code; live preview of HTML/JS web pages; Python analysis with charts; GitHub changes.
- Text, research & voice: web research with sources, document analysis, PDF/Word/Excel/PowerPoint output, translation, live voice mode with 8 voices, text-to-speech.
- One workspace with Text / Image / Video / Code modes; projects, memory, scheduled tasks, share links.

## Plans
- Free plan; paid plans billed monthly or yearly. Details: ${SEO.url}/#plans

## Company
- Founder: ${SEO.founder} (sole proprietor), Baku, Azerbaijan. Founded ${SEO.foundingYear}.
- Contact: ${SEO.email}

## Pages
- About: ${SEO.url}/about
- Terms: ${SEO.url}/terms
- Privacy: ${SEO.url}/privacy
- Refund policy: ${SEO.url}/refund-policy
- AI notice: ${SEO.url}/ai-notice
`;
}
