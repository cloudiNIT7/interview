
export enum InterviewStatus {
  IDLE = 'IDLE',
  PREPARING = 'PREPARING',
  ACTIVE = 'ACTIVE',
  FINISHED = 'FINISHED'
}

export interface TranscriptionEntry {
  role: 'user' | 'interviewer';
  text: string;
  timestamp: number;
  score?: number;
}

export enum ExperienceLevel {
  FRESHER = 'Fresher',
  MID_LEVEL = 'Mid-level',
  EXPERIENCED = 'Experienced',
  PROFESSIONAL = 'Professional'
}

/** Question depth of the chosen track, independent of the candidate's seniority. */
export type TrackDifficulty = 'Basic' | 'Medium' | 'Hard';

export interface Candidate {
  fullName: string;
  email: string;
}

export interface InterviewConfig {
  topic: string;
  durationMinutes: number;
  subTopics: string[];
  experienceLevel: ExperienceLevel;
  difficulty: TrackDifficulty;
  candidate: Candidate;
}

export interface InterviewFeedback {
  overallScore: number;
  technicalProficiency: number;
  communication: number;
  strengths: string[];
  weaknesses: string[];
  missingImports: string[];
  detailedEvaluation: string;
}
