import type { MatchResponse, Play } from '../../src/types';

export interface PlayBatch {
  id: string;
  revision: string;
  base: string | null;
  offset: number;
  count: number;
  plays: Play[];
  fetchedAt: string;
  stale: boolean;
}

export function mergePlays(id: string, previous: Play[], since: string, batch: PlayBatch) {
  const { offset, count, plays, base } = batch;
  if (batch.id !== id || !batch.revision || !Number.isFinite(Date.parse(batch.fetchedAt)) ||
      !Array.isArray(plays) || !Number.isInteger(offset) || offset < 0 || offset > previous.length ||
      offset + plays.length !== count || (offset > 0 && (!since || base !== since))) {
    throw new Error('Invalid event revision');
  }
  if (!offset) return plays;
  if (offset === previous.length && !plays.length) return previous;
  return previous.slice(0, offset).concat(plays);
}

export function withPlays(match: MatchResponse, plays: Play[], playsFetchedAt: string | undefined,
                          playsError: string | null): MatchResponse {
  const latestPlay = plays.at(-1) ?? null;
  return {
    ...match, plays, playsFetchedAt, playsError, latestPlay, playCount: plays.length,
    latestPlayClock: latestPlay?.totalClock ?? null,
    source: { ...match.source, playByPlay: plays.length > 0,
      tracksBall: plays.some(p => p.x != null && p.y != null) },
  };
}

export function inBreak(match: MatchResponse) {
  return /half.?time|break|suspend|delay/i.test(match.status.name);
}

// Count from the first display of a position, not the source's wall clock.
// A full calibration can replace the entire array without changing the play.
export function positionSince(match: MatchResponse, event: Play | null, prior?: Play | null, since?: number) {
  if (match.status.state !== 'in' || inBreak(match) || event?.period !== match.status.period) return;
  if (since !== undefined && prior && prior.period === event.period && prior.id === event.id &&
      prior.totalClock === event.totalClock && prior.x === event.x && prior.y === event.y &&
      prior.x2 === event.x2 && prior.y2 === event.y2) return since;
  return Date.now();
}

export function nextPoll(match: MatchResponse | null, failures: number, started: number) {
  const slow = match && (match.status.state !== 'in' || inBreak(match));
  const interval = Math.min(30000, (slow ? 15000 : 5000) * 2 ** Math.min(failures, 3));
  return Math.max(1000, interval - (Date.now() - started));
}
