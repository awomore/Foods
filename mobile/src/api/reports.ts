import { api } from './client';

// What can be reported (backend routes/reports.js). Gallery photos and albums
// have their own report (galleryApi.report).
export type ReportTarget =
  | 'cook' | 'user' | 'diary_post' | 'diary_comment' | 'chop_talk_post'
  | 'chop_talk_reply' | 'community_post' | 'community_reply' | 'customer_post'
  | 'review' | 'story';

export const REPORT_REASONS = [
  'spam', 'harassment', 'hate', 'sexual', 'violence', 'scam', 'food_safety', 'other',
] as const;
export type ReportReason = typeof REPORT_REASONS[number];

export const reportsApi = {
  send: (target_type: ReportTarget, target_id: string, reason: ReportReason, details?: string) =>
    api.post<{ ok: true }>('/reports', { target_type, target_id, reason, details }, { noRetry: true }),
};
