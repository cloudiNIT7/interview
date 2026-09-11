/**
 * Client for `/api/email`. The report is emailed from the server so that the
 * mail provider credentials and the sending domain stay server-side.
 */
import { InterviewFeedback, TranscriptionEntry } from '../types';

export interface SendReportRequest {
  candidateName: string;
  candidateEmail: string;
  topic: string;
  experienceLevel: string;
  feedback: InterviewFeedback;
  transcript: TranscriptionEntry[];
}

export interface SendReportResult {
  sent: boolean;
  to: string;
  provider: string;
}

export async function sendReportEmail(request: SendReportRequest): Promise<SendReportResult> {
  const res = await fetch('/api/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      candidateName: request.candidateName,
      candidateEmail: request.candidateEmail,
      topic: request.topic,
      experienceLevel: request.experienceLevel,
      overallScore: request.feedback.overallScore,
      technicalProficiency: request.feedback.technicalProficiency,
      communication: request.feedback.communication,
      strengths: request.feedback.strengths,
      weaknesses: request.feedback.weaknesses,
      missingImports: request.feedback.missingImports,
      detailedEvaluation: request.feedback.detailedEvaluation,
      transcript: request.transcript.map((t) => ({ role: t.role, text: t.text })),
    }),
  });

  if (!res.ok) {
    let message = `Email request failed (${res.status})`;
    try {
      const body = await res.json();
      message = (body as any)?.error || message;
    } catch {
      /* keep the status-based message */
    }
    throw new Error(message);
  }

  return res.json();
}
