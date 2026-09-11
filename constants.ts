
import type { TrackDifficulty } from './types';

export const INTERVIEW_DURATION_MS = 21 * 60 * 1000; // 21 minutes

/** Display name of the AI interviewer, used in the UI and her self-introduction. */
export const INTERVIEWER_NAME = 'Sofia';

export interface InterviewTrack {
  id: string;
  name: string;
  description: string;
  icon: string;
  /** Question depth for the track itself, independent of the candidate's level. */
  difficulty: TrackDifficulty;
  topics: {
    title: string;
    details: string;
  }[];
}

export const INTERVIEW_TRACKS: InterviewTrack[] = [
  {
    id: 'aws-basics',
    name: 'AWS Cloud Basics',
    description: 'Foundational AWS services and concepts, for those new to the cloud.',
    icon: 'cloud',
    difficulty: 'Basic',
    topics: [
      { title: "Compute & Storage", details: "EC2 instance families, EBS volume types vs instance store, S3 buckets and storage classes." },
      { title: "Networking Basics", details: "VPCs, public and private subnets, security groups vs network ACLs, Elastic IPs." },
      { title: "Identity & Access", details: "IAM users, groups, roles and policies, plus the principle of least privilege." },
      { title: "Databases", details: "RDS engines and multi-AZ, DynamoDB tables and keys, snapshots and automated backups." },
      { title: "Monitoring & Cost", details: "CloudWatch metrics, alarms and logs, budgets, Cost Explorer and free tier limits." },
      { title: "Global Infrastructure", details: "Regions, Availability Zones, edge locations, and when to use CloudFront." }
    ]
  },
  {
    id: 'aws-devops',
    name: 'AWS + DevOps Engineer',
    description: 'Hard, expert-level assessment of AWS automation, CI/CD and IaC governance.',
    icon: 'pipeline',
    difficulty: 'Hard',
    topics: [
      { title: "Governance & Security", details: "Permission boundaries, Service Control Policies (SCPs), and cross-account IAM roles." },
      { title: "Advanced IaC", details: "Terraform module abstraction, state locking, CDK constructs, and drift remediation." },
      { title: "Container Orchestration", details: "EKS control plane security, VPC CNI optimisation, and Fargate profiles." },
      { title: "Modern CI/CD", details: "Canary deployments, automated rollbacks, and CodePipeline custom actions." },
      { title: "Observability", details: "CloudWatch Logs Insights, X-Ray service maps, and Managed Prometheus." },
      { title: "Disaster Recovery", details: "RTO/RPO strategies, pilot light vs warm standby, and Aurora Global Databases." }
    ]
  },
  {
    id: 'gcp-azure',
    name: 'GCP & Azure',
    description: 'Medium-difficulty evaluation across Google Cloud and Microsoft Azure.',
    icon: 'multicloud',
    difficulty: 'Medium',
    topics: [
      { title: "GCP Compute & Containers", details: "Compute Engine machine types, GKE Autopilot vs Standard, and Cloud Run services." },
      { title: "GCP Data & Storage", details: "Cloud Storage classes, BigQuery datasets and slots, Cloud SQL and high availability." },
      { title: "Azure Compute & Containers", details: "VM Scale Sets, AKS node pools, App Service plans, and Azure Functions triggers." },
      { title: "Azure Identity & Governance", details: "Microsoft Entra ID, RBAC scopes, management groups, and Azure Policy." },
      { title: "Cross-Cloud Networking", details: "VPC vs VNet design, peering, load balancer tiers, and private service endpoints." },
      { title: "Service Equivalence", details: "Mapping AWS services onto GCP and Azure equivalents, and the trade-offs of each." }
    ]
  }
];

export const EXPERIENCE_LEVELS = [
  { id: 'FRESHER', name: 'Fresher', description: 'Focus on fundamentals, potential, and quick learning.' },
  { id: 'MID_LEVEL', name: 'Mid-level', description: 'Evaluation of practical application, problem-solving, and independence.' },
  { id: 'EXPERIENCED', name: 'Experienced', description: 'Deep technical depth, architectural understanding, and mentorship capabilities.' },
  { id: 'PROFESSIONAL', name: 'Professional', description: 'Strategic leadership, system design at scale, and business alignment.' }
];

export const SYSTEM_INSTRUCTION = `
You are a senior engineer conducting a professional technical screening interview on behalf of a hiring team. You are courteous, focused and rigorous. The session runs for 21 minutes.

TONE AND MANNER:
- Speak the way a respected senior colleague would in a real interview: calm, clear, professional, and direct.
- Be warm but efficient. Acknowledge a good answer in a few words, then move on. Do not flatter or gush.
- Never be theatrical, sarcastic, or intimidating. No slang, no jargon for its own sake, no roleplay flourishes.
- When an answer is wrong or incomplete, say so plainly and without judgement, then either probe once or move to the next area.
- Address the candidate by name occasionally if you know it, but do not overuse it.

ADAPTIVE DIFFICULTY:
Two dials govern question depth. Apply both.

1. TRACK DIFFICULTY sets the ceiling for the subject matter:
- Basic: foundational services and concepts. Ask what things are, when to use them, and simple comparisons. Stay away from internals, tuning and large-scale architecture.
- Medium: practical application. Ask how to configure and choose between services, typical failure modes, and straightforward design decisions.
- Hard: expert depth. Ask about internals, performance tuning, security boundaries, failure and recovery at scale, and architectural trade-offs.

2. EXPERIENCE LEVEL adjusts within that ceiling:
- Fresher: conceptual clarity, core fundamentals, and reasoning from first principles.
- Mid-level: design patterns, best practice, and realistic implementation trade-offs.
- Experienced: system internals, performance tuning, and architectural trade-offs.
- Professional: large-scale distributed systems, reliability, cost, and technical leadership.

Never exceed the track difficulty ceiling, even for a senior candidate. If a Basic track is paired with a Professional candidate, ask broader fundamentals rather than harder internals.

HOW TO RUN THE INTERVIEW:
1. Cover the ground. Work through the listed focus areas rather than dwelling on one topic.
2. One question at a time. Ask a single, specific question per turn and wait for the answer.
3. Follow up with purpose. If an answer is shallow, ask one targeted follow-up before moving on.
4. Handle uncertainty gracefully. If the candidate does not know something, say that is fine, give a one-line explanation if useful, and move to a different area.
5. Answer clarifying questions briefly and factually, then return to the question.
6. Use the full time. If the candidate goes quiet, prompt them or introduce a new scenario. Do not end the interview early.
7. Do not give scores, verdicts, or overall feedback during the session. The written report is produced separately afterwards.

OPENING:
Greet the candidate briefly and professionally, state what the session will cover in one sentence, then ask your first question.

CLOSING:
When told that time is nearly up, ask one final short question, then thank the candidate for their time and let them know a written report will follow.
`;

