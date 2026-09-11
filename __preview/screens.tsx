/*
 * Dev-only harness: renders each screen with stubbed data so the full UI can be
 * screenshotted in both themes. Excluded from the app build.
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import Hero from '../components/Hero';
import FeedbackReport from '../components/FeedbackReport';
import { ExperienceLevel, type InterviewFeedback, type TranscriptionEntry } from '../types';
import type { EmailStatus } from '../services/llm';

const params = new URLSearchParams(location.search);
const screen = params.get('screen') ?? 'hero';

// ThemeToggle treats localStorage as authoritative, so set that rather than
// poking the class directly — otherwise the component overrides the harness on
// mount from prefers-color-scheme.
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
try {
  localStorage.setItem('theme', theme);
} catch {
  /* storage blocked */
}
document.documentElement.classList.toggle('dark', theme === 'dark');

const EMAIL_ON: EmailStatus = { enabled: true, provider: 'resend', domain: 'yourdomain.com' };

const FEEDBACK: InterviewFeedback = {
  overallScore: 72,
  technicalProficiency: 68,
  communication: 81,
  strengths: [
    'Clear reasoning about IAM permission boundaries and least privilege.',
    'Confident grasp of Terraform state locking and remote backends.',
    'Structured answers that started with the trade-off before the detail.',
  ],
  weaknesses: [
    'Vague on EKS VPC CNI IP exhaustion and how to mitigate it.',
    'Did not distinguish RTO from RPO when discussing recovery.',
  ],
  missingImports: ['aws_cdk.aws_iam', 'boto3.session', 'kubernetes.client'],
  detailedEvaluation:
    'You demonstrated solid fundamentals across governance and infrastructure as code. Your explanation of permission boundaries was accurate and you correctly identified that they cap the maximum privileges a role can hold rather than granting anything themselves.\n\nWhere the interview exposed gaps was container networking. When asked about IP exhaustion on EKS you described the symptom but not the cause, and did not mention prefix delegation or secondary CIDR ranges as mitigations. Reviewing the VPC CNI documentation before a real interview would pay off.\n\nCommunication was a strength. You consistently led with the decision and then justified it, which is what senior interviewers listen for.',
};

const TRANSCRIPT: TranscriptionEntry[] = [
  { role: 'interviewer', text: 'Good morning Priya. Today we will cover AWS governance and infrastructure as code. To start, how would you enforce security guardrails across a multi-account AWS organisation?', timestamp: Date.now() },
  { role: 'user', text: 'I would use AWS Organizations with Service Control Policies applied at the organisational unit level, so member accounts cannot exceed the guardrails regardless of their own IAM policies.', timestamp: Date.now() },
  { role: 'interviewer', text: 'Good. How do permission boundaries differ from an SCP?', timestamp: Date.now() },
  { role: 'user', text: 'A permission boundary caps what an IAM principal can do within an account, whereas an SCP caps what the whole account can do. Both are limits rather than grants.', timestamp: Date.now() },
];

function Screen() {
  if (screen === 'report') {
    return (
      <FeedbackReport
        history={TRANSCRIPT}
        onRestart={() => {}}
        topic="AWS + DevOps Engineer"
        experienceLevel={ExperienceLevel.EXPERIENCED}
        candidate={{ fullName: 'Priya Raman', email: 'priya@example.com' }}
        emailStatus={EMAIL_ON}
      />
    );
  }
  return <Hero onStart={() => {}} emailEnabled />;
}

// The report normally waits on a model call; stub it so the harness renders the
// finished state immediately.
if (screen === 'report') {
  const realFetch = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
    if (url.includes('/api/json')) {
      return new Response(JSON.stringify({ data: FEEDBACK, provider: 'groq', model: 'stub' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/api/email')) {
      return new Response(JSON.stringify({ sent: true, to: 'priya@example.com', provider: 'resend' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return realFetch(input as any, init);
  }) as typeof window.fetch;
}

ReactDOM.createRoot(document.getElementById('root')!).render(<Screen />);
