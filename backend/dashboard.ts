export interface SampleTask {
  id: string;
  title: string;
  description: string;
  kicker: string;
  prompt: string;
  suggestedReply: string;
  cta: string;
  focus: "brief" | "reply" | "checklist";
  tone: "blush" | "sky" | "sage";
}

export const SAMPLE_TASKS: SampleTask[] = [
  {
    id: "landing-page-scope",
    title: "Scope a new landing page",
    description: "Turn a short, vague request into a clear brief. Find the missing budget, content, and launch details before you quote.",
    kicker: "Sample task · 4 min",
    prompt: "Hey! We need a clean landing page for our design studio. We want to launch soon. Can you send a quote?",
    suggestedReply: "We will provide the copy, photos, and logo. The project is done when the site passes QA and gets client sign-off. Our budget is $2,500 and we will host on Vercel.",
    cta: "Start brief",
    focus: "brief",
    tone: "blush",
  },
  {
    id: "reply-reconcile",
    title: "Reconcile a changed client reply",
    description: "Start from a brief, then paste a later reply. BriefReady spots resolved gaps, new scope, and contradictions.",
    kicker: "Sample task · 6 min",
    prompt: "We need a simple web app with login and contact form, 5 pages, launching June 15. Budget is $3,500 on Vercel.",
    suggestedReply: "We need user login and Stripe checkout. There is no rush, launching August 20 is fine. Budget is $4,000.",
    cta: "Open brief",
    focus: "reply",
    tone: "sky",
  },
  {
    id: "ready-brief",
    title: "Review a complete, ready brief",
    description: "Open a brief with strong evidence for all eight slots. Check the readiness score, then export the checklist and questions.",
    kicker: "Sample task · 3 min",
    prompt: "Build a 6-page marketing website for our design studio. Use a minimal, editorial style with plenty of whitespace. We will provide all copy, photos, and the logo. The site needs a contact form, case study pages, and a CMS for our team. Launch by August 20. Budget is $6,000, and we will host on Vercel. The project is done when the site passes QA and gets client sign-off.",
    suggestedReply: "",
    cta: "Review brief",
    focus: "checklist",
    tone: "sage",
  },
];
