import { create } from 'zustand';
import { api } from '../net/api';

export interface CommentRec {
  id: string; threadId: string | null; userId: string | null; username: string | null;
  ax: number | null; ay: number | null; w: number | null; h: number | null;
  body: string; createdAt: number; editedAt: number | null; resolvedAt: number | null; resolvedBy: string | null;
}
export interface Thread extends CommentRec { replies: CommentRec[]; n: number }

interface CommentsState {
  drawingId: string | null;
  list: CommentRec[];
  error: string;
  /** Area picked with the comment tool, waiting for the first comment (canvas coordinates, inclusive). */
  draft: { x0: number; y0: number; x1: number; y1: number } | null;
  active: string | null;
  showResolved: boolean;
}

export const useComments = create<CommentsState>(() => ({ drawingId: null, list: [], error: '', draft: null, active: null, showResolved: false }));

export async function loadComments(drawingId: string) {
  if (useComments.getState().drawingId !== drawingId) useComments.setState({ drawingId, list: [], draft: null, active: null });
  try {
    const { comments } = await api<{ comments: CommentRec[] }>('GET', `/api/drawings/${drawingId}/comments`);
    if (useComments.getState().drawingId === drawingId) useComments.setState({ list: comments, error: '' });
  } catch (e) {
    useComments.setState({ error: (e as Error).message });
  }
}

/** Threads in creation order, numbered from 1, with their replies. */
export function threadsOf(list: CommentRec[]): Thread[] {
  const roots = list.filter((c) => !c.threadId);
  return roots.map((r, i) => ({ ...r, n: i + 1, replies: list.filter((c) => c.threadId === r.id) }));
}
