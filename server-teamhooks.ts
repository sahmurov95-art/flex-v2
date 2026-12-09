/**
 * Tiny registry so payment code (server-gateways / server-creem) can hand team purchases to server-teams
 * without an import cycle. server-teams registers the handlers when its router is created.
 */
export interface TeamOrder {
  id: string;
  user_id: string;
  kind: string;
  item: string;
  period: string;
  meta?: { name?: string; seats?: number } | null;
}

export const teamHooks: {
  /** A paid team checkout → create the team (or add time). */
  fulfil: ((order: TeamOrder, extra?: { subId?: string; portal?: string }) => Promise<void>) | null;
  /** A team subscription renewed → extend the team; returns the owner id, or null if no team uses this subscription. */
  renew: ((subId: string, until: Date) => Promise<{ ownerId: string; plan: string } | null>) | null;
} = { fulfil: null, renew: null };
