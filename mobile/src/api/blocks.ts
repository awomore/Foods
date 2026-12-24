import { api } from './client';

export interface BlockedAccount {
  user_id: string;
  full_name: string | null;
  avatar_url: string | null;
  cook_id: string | null;
  cook_name: string | null;
  cook_avatar: string | null;
  created_at: string;
}

// Blocking another user (backend routes/blocks.js). A block hides each person
// from the other and stops the blocked person contacting the blocker.
export const blocksApi = {
  list: () => api.get<{ blocks: BlockedAccount[] }>('/blocks'),
  blockCook: (cookId: string, reason?: string) =>
    api.post<{ ok: true; user_id: string }>('/blocks', { cook_id: cookId, reason }, { noRetry: true }),
  blockUser: (userId: string, reason?: string) =>
    api.post<{ ok: true; user_id: string }>('/blocks', { user_id: userId, reason }, { noRetry: true }),
  unblock: (userId: string) => api.delete<{ ok: true }>(`/blocks/${userId}`),
};
