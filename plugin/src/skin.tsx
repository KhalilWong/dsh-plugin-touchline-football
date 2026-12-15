/**
 * Touchline — browser half: one match, two faces.
 *
 *  - a floating window (`shell.overlay`) carries the picture: drag to move,
 *    three sizes, and its own live-match menu;
 *  - a one-line pill under the composer carries the status: clock and score at
 *    a glance, a click to show or hide the window, and a `▾` to switch match.
 *
 * Both read one store, so the pill and the window never disagree. The shell
 * itself is untouched: nothing is painted over the pitch and no host surface is
 * restyled. The dock also opens the schedule and local replay chooser.
 *
 * @module dsh-plugin-touchline/client
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MatchEngine, registerTeamColor } from '../../src/lib/engine';
import type { EngineSnapshot, MatchResponse, MatchSummary } from '../../src/types';
import { keyMoments, labels, located, type KeyMoment } from './moments';
import { MomentReview } from './review';
import { Stats, Lineups } from './Panels';
import { makeDemo } from '../../src/replay/demo.mjs';
import { clockLabel, createReplayMatch, frameAt, validReplay, playerTrail, replayEnd, advanceReplay, replayChapters, type ReplayFile } from '../../src/replay/format';
import { Chooser, preferences, type Preferences, type Reminder } from './Chooser';
import { kickoff } from './calendar';
import widgetCss from './skin.css?inline';
import { inBreak, mergePlays, nextPoll, positionSince, withPlays, type PlayBatch } from './live';

const API = '/api/touchline';
const LIVE_POLL_MS = 30_000;

const SIZES = [
  { width: 400, height: 268 },
  { width: 540, height: 352 },
  { width: 760, height: 486 },
];
const DEFAULT_SIZE = 1;

const STORE = {
  prefs: 'dsh.touchline.preferences',
  resume: 'dsh.touchline.resume',
  delay: 'dsh.touchline.delay',
  pos: 'dsh.touchline.position',
  size: 'dsh.touchline.size',
  open: 'dsh.touchline.open',
  events: 'dsh.touchline.events',
};

/** Height of the key-event log under the pitch. */
const EVENTS_HEIGHT = 128;
/** Boss key: hide window and pill at once, press again to bring them back. */
const BOSS_KEY = { code: 'KeyX', label: 'Ctrl+Shift+X' };

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: keep the session-only value */
  }
}

interface ReplayEntry {
  id: string;
  title: string;
  duration: number;
  fps: number;
}

const tabs = { pitch:'球场', events:'事件', stats:'统计', lineups:'阵容' };
type Tab = keyof typeof tabs;
interface LiveView {
  prefs: Preferences;
  picked?: MatchSummary;
  notice?: string;
  speed: number;
  trail: number;
  tab: Tab;
  review?: MomentReview;
  correction?: string;
  delay: number;
  matches: MatchSummary[];
  selectedId: string | null;
  match: MatchResponse | null;
  snapshot: EngineSnapshot | null;
  positionSince?: number;
  error: string | null;
  windowOpen: boolean;
  eventsOpen: boolean;
  hidden: boolean;
  hasCoordinates: boolean;
  replays: ReplayEntry[];
  listWarning?: string;
  replayError?: string;
  scheduleUnavailable?: boolean;
  mode: 'live' | 'replay';
  replayTitle: string;
  replayClock: string;
  replayPlaying: boolean;
  replayBallMissing?: boolean;
  replaySeconds?: number;
  replayPeriod?: number;
}

const savedDelay = readStored<number>(STORE.delay, 0);
const view: LiveView = {
  prefs:preferences(readStored(STORE.prefs,{layout:readStored(STORE.events,true)?'详细':'标准'})),
  speed:1, trail:-1,
  tab:'pitch',
  delay: [15,30,60].includes(savedDelay) ? savedDelay : 0,
  matches: [],
  selectedId: null,
  match: null,
  snapshot: null,
  error: null,
  windowOpen: readStored<boolean>(STORE.open, true),
  eventsOpen: readStored<boolean>(STORE.events, true),
  hidden: false,
  hasCoordinates: true,
  replays: [],
  mode: 'live',
  replayTitle: '',
  replayClock: '0:00',
  replayPlaying: false,
};

/** Playback state for a loaded replay file (module-scoped, like `view`). */
const playback = {
  updatedAt: 0,
  key: '',
  savedAt: 0,
  file: null as ReplayFile | null,
  index: 0,
  playing: false,
};

const listeners = new Set<() => void>();

function update(patch: Partial<LiveView>) {
  Object.assign(view, patch);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changePrefs(patch:Partial<Preferences>) {
  const prefs=preferences({...view.prefs,...patch});
  if (patch.layout) {
    const eventsOpen=prefs.layout==='详细';
    writeStored(STORE.events,eventsOpen);
    update({eventsOpen,tab:'pitch',review:undefined});
  }
  writeStored(STORE.prefs,prefs);
  update({prefs,notice:patch.alerts?undefined:view.notice});
}

function replayKey(file:ReplayFile) {
  // Keep only an opaque, bounded content fingerprint, never filenames or titles.
  let hash=2166136261;
  const step=Math.max(1,Math.floor(file.frames.length/128));
  for (let i=0;i<file.frames.length;i+=step) hash=Math.imul(hash^Math.round((file.frames[i]??-1)*1000),16777619);
  for (const c of file.title+file.duration+file.fps+file.frames.length) hash=Math.imul(hash^c.charCodeAt(0),16777619);
  return (hash>>>0).toString(36);
}

function resumeEntries() {
  const list=readStored<[string,number][]>(STORE.resume,[]);
  return Array.isArray(list)?list.filter(e=>Array.isArray(e) && typeof e[0]==='string' && /^[a-z0-9]{1,7}$/.test(e[0]) && Number.isFinite(e[1]) && e[1]>0):[];
}

function saveProgress() {
  const {file,index,key}=playback;
  if (!file || !key) return;
  const entries=resumeEntries().filter(([k])=>k!==key);
  if(index>0 && index<replayEnd(file)) entries.unshift([key,index]);
  writeStored(STORE.resume,entries.slice(0,20));
  playback.savedAt=Date.now();
}

function setWindowOpen(open: boolean) {
  if (!open) saveProgress();
  writeStored(STORE.open, open);
  update({ windowOpen: open });
}

function toggleEvents(open: boolean) {
  writeStored(STORE.events, open);
  const prefs:Preferences={...view.prefs,layout:open?'详细':'标准'};
  writeStored(STORE.prefs,prefs);
  update({ eventsOpen: open,prefs });
}

function isBossCombo(event: KeyboardEvent) {
  return (
    (event.ctrlKey || event.metaKey) && event.shiftKey && event.code === BOSS_KEY.code
  );
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', signal, headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
}

/**
 * Live matches for today. Prefers the filtered route; a host still running an
 * older build answers on the full board, so the window keeps working without a
 * host restart after the upgrade.
 */
async function loadDay(date:string,signal:AbortSignal) {
  const data=await getJson<{matches:MatchSummary[];stale?:boolean}>(API+'/scoreboard?date='+date,signal);
  if (!Array.isArray(data.matches)) throw new Error('schedule');
  return data;
}

async function fetchLive() {
  try {
    const data = await getJson<{ matches?: MatchSummary[];stale?:boolean }>(`${API}/live?adjacent=1`);
    return {matches:Array.isArray(data.matches) ? data.matches : [], stale:data.stale};
  } catch {
    const data = await getJson<{ matches?: MatchSummary[] }>(`${API}/scoreboard`);
    return {stale:false,matches:(Array.isArray(data.matches) ? data.matches : []).filter(
      (item) => item?.status?.state === 'in',
    )};
  }
}

/** Polling and engine state, independent of any DOM: both faces can unmount. */
class LiveFeed {
  engine = new MatchEngine();
  private timers = new Set<number>();
  private matchTimer: number | undefined;
  private generation = 0;
  private disposed = false;
  private replayController: AbortController | undefined;
  private listGeneration = 0;
  private matchController: AbortController | undefined;
  private failures = 0;
  private latest: MatchResponse | null = null;
  private playController?: AbortController;
  private playTimer?: number;
  private playFailures = 0;
  private finalReads = 0;
  private revision = '';
  private fullAt = 0;
  private noticeTimer?:number;
  private seenReds=new Set<string>();
  private delayed = new Set<number>();

  start() {
    void this.probe();
    void this.pollLive();
    void this.loadReplays();
  }

  /** Replay files placed next to the project (`data/replay`), if the host has any. */
  async loadReplays() {
    const generation = ++this.listGeneration;
    try {
      const data = await getJson<{ replays?: ReplayEntry[]; warning?: string }>(`${API}/replays`);
      if (!this.disposed && generation === this.listGeneration) update({ listWarning: data.warning, replays: Array.isArray(data.replays) ? data.replays : [] });
    } catch {
      if (!this.disposed && generation === this.listGeneration) update({ listWarning: '回放列表读取失败，请重新打开菜单重试。' });
    }
  }

  /** Ask the host which source it runs and whether it carries pitch positions. */
  private async probe() {
    try {
      const info = await getJson<{ capabilities?: { coordinates?: boolean } }>(`${API}/health`);
      if (!this.disposed) {
        update({ hasCoordinates: info?.capabilities?.coordinates !== false });
      }
    } catch {
      /* older host build: assume coordinates, the live call decides */
    }
  }

  dispose() {
    saveProgress();
    this.disposed = true;
    this.cancelMatch();
    this.engine = new MatchEngine();
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers.clear();
    playback.file = null;
    playback.playing = false;
    playback.index = 0;
    update({ picked:undefined, selectedId: null, match: null, snapshot: null, mode: 'live', replays: [], matches: [], listWarning: undefined, scheduleUnavailable: false, replayError: undefined,
      replayTitle: '', replayClock: '0:00', replayPlaying: false, hidden: false, error: null });
  }

  private cancelMatch() {
    if (this.noticeTimer!==undefined) window.clearTimeout(this.noticeTimer);
    this.seenReds.clear();
    update({tab:'pitch',review:undefined,correction:undefined,notice:undefined,positionSince:undefined});
    this.generation += 1;
    this.stopPlays();
    for (const timer of this.delayed) window.clearTimeout(timer);
    this.delayed.clear();
    this.latest = null;
    this.playFailures = this.finalReads = this.fullAt = 0;
    this.revision = '';
    this.replayController?.abort();
    this.replayController = undefined;
    this.matchController?.abort();
    this.matchController = undefined;
    this.failures = 0;
    if (this.matchTimer !== undefined) window.clearTimeout(this.matchTimer);
    this.matchTimer = undefined;
  }

  showTab(tab: Tab) {
    if (!this.disposed) update({tab,review:undefined});
  }

  reviewMoment(row: KeyMoment) {
    if (this.disposed || !view.match || view.mode!=='live' || !view.hasCoordinates) return;
    const current=keyMoments(view.match).find(r=>r.key===row.key);
    if(!current || !located(current.action) || !Number.isFinite(current.action.totalClock)) return;
    update({tab:'pitch',review:new MomentReview(view.match,current)});
  }

  select(id: string, picked?:MatchSummary) {
    if (this.disposed) return;
    update({ replayError: undefined });
    saveProgress();
    if(picked) changePrefs({recent:[id,...view.prefs.recent.filter(v=>v!==id)].slice(0,12)});
    const wasReplay = view.mode === 'replay';
    this.cancelMatch();
    if (wasReplay) {
      playback.file = null;
      playback.playing = false;
      update({ mode: 'live', replayTitle: '', replayPlaying: false });
    }
    update({ selectedId:id, picked:picked ?? view.matches.find(m=>m.id===id) ?? (view.picked?.id===id?view.picked:undefined),
      windowOpen: picked ? true : view.windowOpen, match:null, snapshot:null, error:null });
    this.engine = new MatchEngine();
    void this.pollMatch();
  }

  /** Load one replay JSON and switch the window into replay mode. */
  async playReplay(id: string, local?: File) {
    if (this.disposed) return;
    this.cancelMatch();
    const generation = this.generation;
    try {
      const controller = new AbortController();
      this.replayController = controller;
      update({ replayError: undefined });
      if (local && local.size>96*1024*1024) throw new Error('size');
      const file:ReplayFile = local ? JSON.parse(await local.text()) : id === ':demo' ? makeDemo() :
        await getJson<ReplayFile>(`${API}/replay?id=${encodeURIComponent(id)}`, controller.signal);
      if (this.disposed || generation !== this.generation) return;
      if (!validReplay(file)) throw new Error('invalid replay');
      file.id = id;
      saveProgress();
      const key=id===':demo'?'':replayKey(file);
      const saved=resumeEntries().find(([k])=>k===key)?.[1]??0;
      const start=saved<replayEnd(file)?saved:0;
      const firstFrame = frameAt(file, start);
      const engine = new MatchEngine();
      engine.setMatch(createReplayMatch(file));
      registerTeamColor(file.teams[0].id, file.teams[0].color);
      registerTeamColor(file.teams[1].id, file.teams[1].color);
      this.engine = engine;
      playback.file = file;
      playback.key=key;
      playback.index=start;
      playback.savedAt=Date.now();
      playback.updatedAt = typeof performance !== 'undefined' ? performance.now() : 0;
      playback.playing = true;
      update({
        mode: 'replay',
        replayTitle: file.title,
        speed:1,trail:-1,
        replayClock: clockLabel(file, start),
        replaySeconds: start/file.fps,
        replayPeriod: file.periods?.[Math.floor(start)] ?? 1,
        replayBallMissing: !firstFrame.ball,
        replayPlaying: true,
        windowOpen: true,
        match: null,
        snapshot: null,
        error: null,
      });
    } catch (error) {
      if (this.disposed || generation !== this.generation) return;
      update({ replayError: local && local.size>96*1024*1024?'文件超过 96 MiB，请先裁剪。':'回放读取失败，请检查文件或重新转换，再从菜单选择。' });
      if (view.mode === 'live') void this.pollMatch();
    } finally {
      if (generation === this.generation) this.replayController = undefined;
    }
  }

  private schedule(run: () => void, ms: number) {
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }

  private async pollLive() {
    if (this.disposed) return;
    try {
      const {matches,stale} = await fetchLive();
      if (this.disposed) return;
      update({ matches, scheduleUnavailable: !!stale });
      // The live listing can drop a game before its final detail arrives.
      if (view.mode === 'live' && !this.replayController && !view.selectedId && matches.length) this.select(matches[0].id);
    } catch (error) {
      if (!this.disposed) {
        update({ scheduleUnavailable: true });
      }
    } finally {
      if (!this.disposed) this.schedule(() => void this.pollLive(), LIVE_POLL_MS);
    }
  }

  setDelay(seconds: number) {
    if (![0, 15, 30, 60].includes(seconds) || seconds === view.delay) return;
    writeStored(STORE.delay, seconds);
    update({ delay: seconds });
    if (view.mode === 'live' && view.selectedId) this.select(view.selectedId);
  }

  // Keep the newest state separate from the deliberately delayed view. Score
  // and event responses are immutable snapshots and may arrive in either order.
  private notify(prior:MatchResponse|null,match:MatchResponse) {
    if (match.stale || !view.prefs.alerts.length) return;
    const events:Reminder[]=[];
    if(prior && prior.id===match.id) {
      if(prior.status.state==='pre' && match.status.state==='in') events.push('开赛');
      if(match.home.score>prior.home.score || match.away.score>prior.away.score) events.push('进球');
      if(prior.status.state!=='post' && match.status.state==='post') events.push('终场');
    }
    if (view.prefs.alerts.includes('红牌')) {
      if (prior && !this.seenReds.size) {
        for (const row of keyMoments(prior)) if (row.kind==='red') this.seenReds.add(row.key);
      }
      for (const row of keyMoments(match)) {
        if(row.kind!=='red'||this.seenReds.has(row.key)) continue;
        this.seenReds.add(row.key);
        if(prior && (!match.splitPlays || prior.playsFetchedAt) && !events.includes('红牌')) events.push('红牌');
      }
    }
    const enabled=events.filter(v=>view.prefs.alerts.includes(v));
    if(!enabled.length || view.hidden) return;
    if(this.noticeTimer!==undefined) window.clearTimeout(this.noticeTimer);
    update({notice:enabled.join(' · ')+' · '+match.home.abbr+' '+match.home.score+'–'+match.away.score+' '+match.away.abbr});
    this.noticeTimer=window.setTimeout(()=>update({notice:undefined}),6000);
  }

  private publish(match: MatchResponse) {
    this.latest = match;
    const generation = this.generation;
    const show = () => {
      if (this.disposed || this.generation !== generation) return;
      const prior=view.match;
      this.notify(prior,match);
      let correction=view.correction;
      if (prior && prior.id===match.id && !match.stale &&
          (prior.home.score!==match.home.score || prior.away.score!==match.away.score)) {
        correction=prior.home.score>match.home.score || prior.away.score>match.away.score
          ? '比分更正 '+prior.home.score+'–'+prior.away.score+' → '+match.home.score+'–'+match.away.score
          : undefined;
      }
      const review=view.review;
      const stillValid=review && keyMoments(match).some(row=>
        row.key===review.row.key && row.kind===review.row.kind && row.action.totalClock===review.row.action.totalClock &&
        row.action.x===review.row.action.x && row.action.y===review.row.action.y &&
        row.action.x2===review.row.action.x2 && row.action.y2===review.row.action.y2);
      this.engine.setMatch(match, true);
      const snapshot = this.engine.snapshot();
      update({
        review:stillValid && !(correction && correction!==view.correction && review.row.score) ? review : undefined, correction,
        match, snapshot,
        positionSince: positionSince(match, snapshot.lastEvent, view.snapshot?.lastEvent,
          prior?.id === match.id ? view.positionSince : undefined),
        error: match.stale ? '比分同步异常' : match.playsError ? '事件数据暂不可用' : null,
      });
    };
    if (!view.delay) return show();
    const timer = window.setTimeout(() => {
      this.delayed.delete(timer);
      show();
    }, view.delay * 1000);
    this.delayed.add(timer);
  }

  private stopPlays() {
    this.playController?.abort();
    this.playController = undefined;
    if (this.playTimer !== undefined) window.clearTimeout(this.playTimer);
    this.playTimer = undefined;
  }

  private async pollPlays(final = false) {
    const id = view.selectedId;
    if (!id || !this.latest?.splitPlays || this.playController || this.disposed) return;
    const controller = this.playController = new AbortController();
    const started = Date.now();
    const since = !final && started - this.fullAt < 60000 ? this.revision : '';
    const current = () => this.playController === controller && this.latest?.splitPlays;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
      const url = `${API}/match?id=${encodeURIComponent(id)}&part=plays`;
      const batch = await getJson<PlayBatch>(since ? url + '&since=' + encodeURIComponent(since) : url, signal);
      if (!current()) return;
      const latest = this.latest!;
      if (batch.stale) throw new Error('stale plays');
      if (latest.playsFetchedAt && Date.parse(batch.fetchedAt) < Date.parse(latest.playsFetchedAt)) return;
      const plays = mergePlays(id, latest.plays, since, batch);
      if (!batch.offset && !since) this.fullAt = started;
      this.revision = batch.revision;
      this.playFailures = 0;
      this.publish(withPlays(latest, plays, batch.fetchedAt, null));
    } catch {
      if (!current()) return;
      this.revision = '';
      this.playFailures++;
      this.publish({ ...this.latest!, playsError: '事件暂不可用' });
    } finally {
      if (current()) {
        this.playController = undefined;
        if (!final && this.latest!.status.state !== 'post') {
          const wait = nextPoll(this.latest!, this.playFailures, started);
          this.playTimer = window.setTimeout(() => void this.pollPlays(), wait);
        }
      }
    }
  }

  private async pollMatch() {
    const id = view.selectedId;
    const generation = this.generation;
    if (!id || this.disposed || view.mode !== 'live') return;
    const current = () => !this.disposed && view.mode === 'live' &&
      view.selectedId === id && generation === this.generation;
    const started = Date.now();
    this.matchController = new AbortController();
    try {
      const signal = AbortSignal.any([this.matchController.signal,AbortSignal.timeout(15000)]);
      let match = await getJson<MatchResponse>(`${API}/match?id=${encodeURIComponent(id)}&part=score`, signal);
      if (!current()) return;
      const previous = this.latest;
      if (match.id !== id) throw new Error('比赛编号不匹配');
      if (previous?.fetchedAt && match.fetchedAt && Date.parse(match.fetchedAt) < Date.parse(previous.fetchedAt)) return;
      if (match.splitPlays) {
        match = withPlays(match, previous?.plays ?? [], previous?.playsFetchedAt, previous?.playsError ?? null);
      } else {
        this.stopPlays();
        if (match.playsError && !match.plays.length && previous) match.plays = previous.plays;
      }
      this.failures = match.stale ? this.failures + 1 : 0;
      this.publish(match);
      if (match.status.state === 'post' && !match.stale) {
        // One more summary and a full event calibration after the whistle.
        this.finalReads++;
        this.stopPlays();
        void this.pollPlays(true);
      } else if (match.status.state !== 'post') {
        this.finalReads = 0;
        if (match.status.state==='pre') this.stopPlays();
        else if (match.splitPlays && this.playTimer === undefined) void this.pollPlays();
      }
    } catch {
      if (current()) {
        this.failures++;
        if (this.latest) this.publish({ ...this.latest, stale: true });
        else update({ error: '比分同步异常，正在重试' });
      }
    } finally {
      if (current() && this.finalReads < 2) {
        this.matchTimer = window.setTimeout(() => void this.pollMatch(),
          nextPoll(this.latest, this.failures, started));
      }
    }
  }
}

let feed: LiveFeed | null = null;

/* ------------------------------------------------------------- shared bits */

function positionWait(state: LiveView) {
  if (state.positionSince === undefined || !state.hasCoordinates || state.review || state.error ||
      state.mode !== 'live' || !state.match || state.match.status.state !== 'in' || inBreak(state.match)) return '';
  const seconds = Math.floor((Date.now() - state.positionSince) / 1000);
  return seconds >= 30 ? `位置已 ${seconds} 秒未更新` : '';
}

function liveQuality(state: LiveView) {
  const match = state.match;
  if (!match) return state.error || (state.delay ? '正在缓冲，比分和球场将同步显示' : '等待比赛数据');
  const age = (value?: string) => {
    const time = Date.parse(value || '');
    return Number.isFinite(time) ? Math.max(0, Math.floor((Date.now() - time) / 1000)) + ' 秒前' : '等待中';
  };
  const sync = '比分 ' + age(match.fetchedAt || match.source.fetchedAt);
  if (match.status.state==='pre') return '未开赛 · '+kickoff(match.date,state.prefs.zone).time;
  if (match.stale) return '比分同步异常 · ' + sync;
  if (match.status.state === 'post') return '终场 · ' + sync;
  const event = state.snapshot?.lastEvent;
  if (match.playsError) return '事件暂不可用' + (event?.period===match.status.period ? '，保留最后位置' : '') + ' · ' + sync;
  if (inBreak(match)) return (/half.?time/i.test(match.status.name) ? '中场休息' : '比赛暂停') + ' · ' + sync;
  if (!state.hasCoordinates) return sync;
  const latest = match.latestPlay;
  if (latest && latest.period === match.status.period &&
      (!Number.isFinite(latest.x) || !Number.isFinite(latest.y))) {
    return sync + ' · 最新事件无位置' + (event && event.period===latest.period ? '，保留上次位置' : '');
  }
  if (!event || event.period !== match.status.period) {
    const label = match.status.period === 2 ? '等待下半场位置数据' : '等待本节位置数据';
    return sync + ' · ' + label;
  }
  const location = event.displayClock || Math.floor(event.totalClock / 60) + "'";
  const sourceAge = event.wallclock && Number.isFinite(Date.parse(event.wallclock))
    ? '（来源 ' + age(event.wallclock) + '）' : '';
  return sync + ' · 最近位置 ' + location + sourceAge;
}

function currentMatch(state: LiveView) {
  return (
    state.match ?? state.matches.find((item) => item.id === state.selectedId) ?? state.picked ?? state.matches[0]
  );
}

/* --------------------------------------------------------- key moments */

function MatchEvents({ match, full=false }: { match: MatchResponse | null; full?:boolean }) {
  const rows = useMemo(() => keyMoments(match), [match]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);

  useEffect(() => {
    const list = listRef.current;
    if (list && stickRef.current) list.scrollTop = list.scrollHeight;
  }, [rows.length]);

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    stickRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
  };

  return (
    <div className={'tl-events'+(full?' is-full':'')}>
      <div className="tl-events__head">
        <span>关键事件</span>
        <em>{rows.length ? `${rows.length} 条 · 有坐标可回看` : '等待中'}</em>
      </div>
      <div className="tl-events__list" ref={listRef} onScroll={onScroll}>
        {rows.length === 0 ? (
          <div className="tl-events__empty">比赛刚开始，还没有关键事件</div>
        ) : (
          rows.map((row) => {
            if (row.kind === 'break') {
              return (
                <div className="tl-ev tl-ev--break" key={row.key}>
                  <span>{row.clock}</span>
                  <em>{row.player}</em>
                </div>
              );
            }
            const team =
              match && row.teamId
                ? row.teamId === match.home.id
                  ? match.home
                  : row.teamId === match.away.id
                    ? match.away
                    : null
                : null;
            const playable=view.hasCoordinates && located(row.action) && Number.isFinite(row.action.totalClock);
            return (
              <button type="button" className={`tl-ev tl-ev--${row.kind}`} key={row.key}
                disabled={!playable} onClick={()=>feed?.reviewMoment(row)}
                title={playable?'回看 · 事件推演':'缺少位置，无法回看'}>
                <span className="tl-ev__min">{row.clock}</span>
                <span className="tl-ev__kind">{labels[row.kind]}</span>
                <span className="tl-ev__team">
                  <i style={{ background: !team ? '#6b7d63' : team===match?.home?'#edc46c':'#87bbff' }} />
                  {team?.abbr ?? '·'}
                </span>
                <span className="tl-ev__who" title={row.player}>{row.player}</span>
                {row.score ? (
                  <span className="tl-ev__score">
                    {row.score.home}–{row.score.away}
                  </span>
                ) : null}
                {playable && <span className="tl-rewind">↶ 回看</span>}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}


function MatchList({state,close}:{state:LiveView;close:()=>void}) {
  const play=(id:string,file?:File)=>{ close();void feed?.playReplay(id,file); };
  return (
    <>
      <div className="tl-menu__head">
        正在直播 · {state.matches.length}
        {state.scheduleUnavailable ? <em>· 赛事源暂不可用，将自动重试</em> : null}
      </div>
      {state.listWarning && <div className="tl-menu__head" role="status">{state.listWarning}</div>}
      {state.replayError && <div className="tl-menu__head" role="alert">{state.replayError}</div>}
      <label className="tl-delay">直播延时
        <select value={state.delay} onChange={e => feed?.setDelay(Number(e.target.value))}>
          <option value={0}>关闭</option>
          {[15, 30, 60].map(seconds => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
        </select>
      </label>
      <Chooser live={state.matches} delay={state.delay} active={state.mode==='live'?state.selectedId:null}
        prefs={state.prefs} change={changePrefs} load={loadDay} pick={item=>{feed?.select(item.id,item);close();}}/>
      <div className="tl-menu__head tl-menu__head--replay">回放 · {state.replays.length} 个本地文件</div>
      <div className="tl-import">
        <button type="button" className="tl-item" onClick={()=>play(':demo')}>播放合成演示 · 30 秒</button>
        <label>导入 JSON<input type="file" accept=".json,application/json" aria-label="导入本地回放"
          onChange={e=>{const file=e.target.files?.[0];if(file) play(':local',file);}}/></label>
      </div>
      {state.replays.map(entry=><button type="button" key={entry.id}
        className={'tl-item'+(state.mode==='replay'&&playback.file?.id===entry.id?' is-active':'')}
        onClick={()=>play(entry.id)}>
        <span className="tl-item__row"><span className="tl-item__team">{entry.title}</span><b>{Math.round(entry.duration)}s</b></span>
        <span className="tl-item__clock">{entry.fps} fps · 逐帧追踪</span>
      </button>)}
    </>
  );
}

/* ----------------------------------------------------------------- window */

interface Point {
  x: number;
  y: number;
}

function MatchWindow() {
  const [state, setState] = useState<LiveView>({ ...view });
  const [open, setOpen] = useState(false);
  const [sizeIndex, setSizeIndex] = useState<number>(() => {
    const stored = readStored<number>(STORE.size, DEFAULT_SIZE);
    return Number.isInteger(stored) && stored >= 0 && stored < SIZES.length ? stored : DEFAULT_SIZE;
  });
  const [pos, setPos] = useState<Point>(() => {
    const stored = readStored<Point | null>(STORE.pos, null);
    if (stored) return stored;
    const startSize = SIZES[sizeIndex] ?? SIZES[DEFAULT_SIZE];
    return {
      x: window.innerWidth - startSize.width - 24,
      y: window.innerHeight - startSize.height - 24,
    };
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reviewProgress = useRef<HTMLProgressElement | null>(null);
  const posRef = useRef<Point>(pos);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  const size = SIZES[sizeIndex];
  const width = size.width;
  const isReplayMode = state.mode === 'replay' && playback.file !== null;
  const minimal=state.prefs.layout==='极简' && !state.review;
  const pitch = isReplayMode || state.tab==='pitch';
  const buffering = !isReplayMode && !!state.delay && !state.match;
  // The window can stay mounted while returning null. Start/stop drawing when
  // its actual canvas appears/disappears, including replay and boss-key changes.
  const canvasReady = pitch && !buffering && !state.hidden && state.windowOpen &&
    (isReplayMode || !!state.match || !!state.picked || state.matches.length > 0) && (isReplayMode || state.hasCoordinates);
  const height = size.height + (isReplayMode ? 68 : minimal?0:32+(state.eventsOpen ? EVENTS_HEIGHT : 0));
  const widthRef = useRef(width);
  const heightRef = useRef(height);
  widthRef.current = width;
  heightRef.current = height;

  useEffect(() => {
    setState({ ...view });
    return subscribe(() => setState({ ...view }));
  }, []);

  useEffect(() => {
    posRef.current = pos;
  }, [pos]);

  const clampPoint = useCallback((point: Point, avoidDock=true): Point => {
    const maxX = Math.max(8, window.innerWidth - widthRef.current - 8);
    const maxY = Math.max(8, window.innerHeight - heightRef.current - 8);
    let x=Math.min(Math.max(8, point.x), maxX);
    let y=Math.min(Math.max(8, point.y), maxY);
    const dock=avoidDock && document.querySelector('.tl-pill')?.getBoundingClientRect();
    if(dock && x<dock.right && x+widthRef.current>dock.left && y<dock.bottom && y+heightRef.current>dock.top) {
      const above=dock.top-heightRef.current-10;
      if(above>=8) y=above;
      else if(dock.left>widthRef.current+18) x=dock.left-widthRef.current-10;
      else if(dock.right+10<=maxX) x=dock.right+10;
    }
    return {x,y};
  }, []);

  useEffect(() => {
    setPos((current) => clampPoint(current));
    const onResize = () => setPos((current) => clampPoint(current));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [width, height, clampPoint, state.hidden, state.windowOpen, state.selectedId]);

  useEffect(() => {
    if (!canvasReady) return;
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    if (!canvas || !host) return;
    const painter = canvas.getContext('2d');
    if (!painter) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let w = 1;
    let h = 1;
    let frame=0, settledAt=0;
    const wake=()=>{
      if(!frame && !document.hidden) frame=requestAnimationFrame(loop);
    };
    const resize = () => {
      wake();
      const rect = host.getBoundingClientRect();
      w = Math.max(1, rect.width);
      h = Math.max(1, rect.height);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    let last = performance.now();
    const resetClock = () => {
      last=performance.now();
      if(document.hidden) {cancelAnimationFrame(frame);frame=0;saveProgress();}
      else wake();
    };
    document.addEventListener('visibilitychange', resetClock);
    let lastPublish = 0;
    const loop = (now: number) => {
      frame=0;
      if(document.hidden || !feed?.engine.match) return;
      if(now-last < 1000/view.prefs.fps-1 && (view.mode!=='replay'||playback.playing)) return wake();
      const elapsed = Math.max(0, (now - Math.max(last, playback.updatedAt)) / 1000);
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const contrast=view.prefs.contrast;

      if (view.mode === 'replay' && playback.file) {
        const file = playback.file;
        const total = replayEnd(file);
        if (playback.playing) {
          playback.index = advanceReplay(file, playback.index, elapsed, view.speed);
          if (playback.index >= total) playback.playing = false;
          if(!playback.playing || Date.now()-playback.savedAt>=5000) saveProgress();
        }
        const replayFrame = frameAt(file, playback.index);
        feed.engine.applyFrame(replayFrame);
        const trail=view.trail<0?undefined:playerTrail(file,playback.index,view.trail);
        feed.engine.draw(painter,w,h,{showNames:false,contrast,trail,hoveredId:file.players[view.trail]?.id});
        if(playback.playing) wake();
        if (now - lastPublish > 450 || (view.replayPlaying && !playback.playing)) {
          lastPublish = now;
          update({
            replayClock: clockLabel(file, playback.index),
            replayPlaying: playback.playing,
            replayBallMissing: !replayFrame.ball,
            replaySeconds: playback.index / file.fps,
            replayPeriod: file.periods?.[Math.min((file.periods?.length ?? 1)-1, Math.floor(playback.index))] ?? 1,
          });
        }
        return;
      }

      const engine=feed.engine;
      const before=engine.motionStamp();
      engine.tick(dt);
      if(view.review || engine.flash || before!==engine.motionStamp()) settledAt=0;
      else if(!settledAt) settledAt=now;
      if(!settledAt || now-settledAt<2000) wake();
      if(view.review && view.review.advance(elapsed)) feed.showTab('pitch');
      if(view.review && reviewProgress.current) reviewProgress.current.value=view.review.elapsed;
      (view.review?.engine ?? feed.engine).draw(painter,w,h,{showNames:false,contrast,review:!!view.review});
      if (now - lastPublish > 900) {
        lastPublish = now;
        update({ snapshot: feed.engine.snapshot() });
      }
    };
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(host);
    let priorMatch=view.match, priorReview=view.review, priorFile=playback.file, priorIndex=playback.index;
    let priorPlaying=playback.playing, priorTrail=view.trail, priorContrast=view.prefs.contrast;
    const unsubscribe=subscribe(()=>{
      if(priorMatch!==view.match || priorReview!==view.review || priorFile!==playback.file ||
         priorPlaying!==playback.playing || priorTrail!==view.trail || priorContrast!==view.prefs.contrast ||
         (!playback.playing && priorIndex!==playback.index)) {
        if(!frame || priorReview!==view.review) last=performance.now();
        settledAt=0;
        wake();
      }
      priorMatch=view.match;priorReview=view.review;priorFile=playback.file;priorIndex=playback.index;
      priorPlaying=playback.playing;priorTrail=view.trail;priorContrast=view.prefs.contrast;
    });
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', resetClock);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [canvasReady, sizeIndex]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    const base = posRef.current;
    dragRef.current = { dx: event.clientX - base.x, dy: event.clientY - base.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    posRef.current=clampPoint({ x: event.clientX - drag.dx, y: event.clientY - drag.dy },false);
    setPos(posRef.current);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* pointer already released */
    }
    const {x,y}=posRef.current;
    const right=window.innerWidth-width-8,bottom=window.innerHeight-height-8;
    const snap=clampPoint({x:x<24?8:right-x<16?right:x,y:y<24?8:bottom-y<16?bottom:y});
    setPos(snap);
    writeStored(STORE.pos,snap);
  };

  const chapters = useMemo(() => playback.file ? replayChapters(playback.file) : [], [playback.file]);
  const isReplay = isReplayMode;
  if (state.hidden || !state.windowOpen) return null;
  if (!isReplay && !currentMatch(state)) return null;

  const selected = isReplay ? null : currentMatch(state);
  const snapshot = state.snapshot;
  const waitLabel = positionWait(state);
  const clock = isReplay
    ? state.replayClock
    : buffering ? '缓冲中' : selected?.status.state==='pre'?'未开赛':(snapshot?.clockLabel ?? selected?.status.displayClock ?? "0'");
  const homeScore = isReplay ? 0 : (snapshot?.score.home ?? selected?.home.score ?? 0);
  const awayScore = isReplay ? 0 : (snapshot?.score.away ?? selected?.away.score ?? 0);

  const cycleSize = () => {
    const next = (sizeIndex + 1) % SIZES.length;
    setSizeIndex(next);
    writeStored(STORE.size, next);
  };

  const toggleReplay = () => {
    if (!playback.file) return;
    const total = replayEnd(playback.file);
    if (!playback.playing && playback.index >= total) {
      playback.index = 0;
      if(feed) feed.engine.ball.trail=[];
    }
    playback.updatedAt = performance.now();
    playback.playing = !playback.playing;
    if (!playback.playing) saveProgress();
    update({ replayPlaying:playback.playing,replaySeconds:playback.index/playback.file.fps,replayClock:clockLabel(playback.file,playback.index) });
  };

  const seekReplay = (seconds: number) => {
    const file = playback.file;
    if (!file || !Number.isFinite(seconds)) return;
    playback.index = Math.max(0, Math.min(replayEnd(file), seconds * file.fps));
    if(feed) feed.engine.ball.trail=[];
    playback.updatedAt = performance.now();
    saveProgress();
    update({ replayPlaying:playback.playing,replayClock: clockLabel(file,playback.index), replaySeconds: playback.index/file.fps,
      replayPeriod: file.periods?.[Math.min((file.periods?.length ?? 1)-1,Math.floor(playback.index))] ?? 1,
      replayBallMissing: !frameAt(file,playback.index).ball });
  };

  const jump=(seconds:number)=>{
    if(playback.file) seekReplay(playback.index/playback.file.fps+seconds);
  };
  const step=(by:number)=>{
    if(!playback.file) return;
    playback.playing=false;
    const next=by<0?Math.ceil(playback.index-1e-7)-1:Math.floor(playback.index+1e-7)+1;
    seekReplay(next/playback.file.fps);
  };
  const shortcut=(e:React.KeyboardEvent<HTMLDivElement>)=>{
    if(!isReplay || open || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing ||
       (e.target as HTMLElement).closest('input,select,button,textarea,[contenteditable]')) return;
    switch(e.key){
      case ' ': if(!e.repeat) toggleReplay();break;
      case 'ArrowLeft':jump(-5);break;
      case 'ArrowRight':jump(5);break;
      case ',':step(-1);break;
      case '.':step(1);break;
      default:return;
    }
    e.stopPropagation();
    e.preventDefault();
  };
  return (
    <div
      className="tl-window"
      data-theme={state.prefs.theme}
      tabIndex={0} onKeyDown={shortcut}
      style={{ left:pos.x, top:pos.y, width, height, opacity:open?1:state.prefs.opacity }}
      data-dsh-touchline-window=""
    >
      <div
        className="tl-head"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <span className={`tl-dot${state.error ? ' is-stale' : ''}${isReplay ? ' is-replay' : ''}`} />
        <span className="tl-clock">{clock}</span>
        {isReplay ? (
          <span className="tl-replay-title" title={state.replayTitle}>
            回放 · {state.replayTitle}{state.replayBallMissing ? ' · 球位置缺失' : ''}
          </span>
        ) : (
          <span className="tl-vs">
            <em>{selected!.home.abbr}</em>
            <b>
              {buffering ? '–' : selected?.status.state==='pre'?'VS':`${homeScore}–${awayScore}`}
            </b>
            <em>{selected!.away.abbr}</em>
            {!buffering && (selected!.home.shootoutScore>0 || selected!.away.shootoutScore>0) &&
              <small>点球 {selected!.home.shootoutScore}–{selected!.away.shootoutScore}</small>}
          </span>
        )}
        <span className="tl-actions">
          {isReplay ? (
            <button type="button" className="tl-icon" title="播放 / 暂停" onClick={toggleReplay}>
              {state.replayPlaying ? '❚❚' : '▶'}
            </button>
          ) : pitch && !minimal ? (
            <button
              type="button"
              className={`tl-icon${state.eventsOpen ? ' is-on' : ''}`}
              title="关键事件记录"
              aria-expanded={state.eventsOpen}
              onClick={() => toggleEvents(!state.eventsOpen)}
            >
              ≡
            </button>
          ) : null}
          <button type="button" className="tl-icon" title="切换窗口尺寸" onClick={cycleSize}>
            ⤢
          </button>
          <button
            type="button"
            className="tl-icon"
            title={`收到胶囊（${BOSS_KEY.label} 一键隐藏）`}
            onClick={() => setWindowOpen(false)}
          >
            –
          </button>
          <button
            type="button"
            className="tl-icon"
            title="切换直播 / 回放"
            aria-expanded={open}
            onClick={() => { if (!open) void feed?.loadReplays(); setOpen(!open); }}
          >
            ▾
          </button>
        </span>
      </div>

      {!isReplay && !minimal && <div className="tl-tabs" role="group" aria-label="直播视图">
        {state.review ? <>
          <span>回看 · 事件推演 · {state.review.row.clock} {labels[state.review.row.kind]}</span>
          <progress ref={reviewProgress} aria-label="回看进度" value={state.review.elapsed} max={state.review.duration}/>
          <button type="button" onClick={()=>feed?.showTab('pitch')}>返回直播</button>
        </> : (Object.keys(tabs) as Tab[]).map(tab=>
          <button type="button" key={tab} aria-pressed={state.tab===tab}
            onClick={()=>feed?.showTab(tab)}>{tabs[tab]}</button>)}
      </div>}
      {buffering ? (
        <div className="tl-body tl-body--muted">延时 {state.delay} 秒 · 等待比赛画面</div>
      ) : !pitch ? (
        !state.match ? <div className="tl-body tl-body--muted">等待比赛数据</div> :
        state.tab==='events' ? <MatchEvents match={state.match} full /> :
        state.tab==='stats' ? <Stats match={state.match} /> : <Lineups match={state.match} />
      ) : state.hasCoordinates || isReplay ? (
        <div className="tl-body">
          <canvas ref={canvasRef} />
        </div>
      ) : (
        <div className="tl-body tl-body--muted">
          当前数据源只有比分和事件，没有球场坐标
        </div>
      )}

      {isReplay && playback.file && <>
        <div className="tl-meta">
          <span>{playback.file.source==='synthetic'?'合成演示':playback.file.source} · {playback.file.fps} fps · 总时长 {clockLabel(playback.file,replayEnd(playback.file))}
            {!state.replayPlaying && ' · 第 '+(Math.floor(Math.min(playback.index+1e-7,Math.ceil(replayEnd(playback.file))-1))+1)+' 帧'}</span>
          <select aria-label="球员轨迹" value={state.trail} onChange={e=>update({trail:Number(e.target.value)})}>
            <option value={-1}>轨迹关</option>
            {playback.file.players.map((p,i)=><option key={p.id} value={i}>
              {playback.file!.teams[0].id===p.teamId?'主':'客'} {p.jersey} · {p.name}
            </option>)}
          </select>
        </div>
        <div className="tl-steps">
          <select aria-label="播放速度" value={state.speed} onChange={e=>{playback.updatedAt=performance.now();update({speed:Number(e.target.value)});}}>
            {[.25,.5,1,1.5,2,3,4].map(v=><option key={v} value={v}>{v}×</option>)}
          </select>
          <button type="button" onClick={()=>jump(-10)}>−10s</button>
          <button type="button" onClick={()=>jump(-5)}>−5s</button>
          <button type="button" onClick={()=>step(-1)}>上一帧</button>
          <button type="button" onClick={()=>step(1)}>下一帧</button>
          <button type="button" onClick={()=>jump(5)}>+5s</button>
          <button type="button" onClick={()=>jump(10)}>+10s</button>
        </div>
        <div className="tl-replay-controls">
        <span>{state.replayPeriod === 2 ? '下半场' : state.replayPeriod === 1 ? '上半场' : `第 ${state.replayPeriod} 节`}</span>
        <input type="range" aria-label="回放进度" min={0} max={playback.file.duration} step={0.1}
          value={state.replaySeconds ?? 0} onChange={e => seekReplay(Number(e.target.value))} />
        <select aria-label="回放片段" value="" onChange={e => seekReplay(Number(e.target.value))}>
          <option value="" disabled>跳转片段</option>
          {chapters.map((chapter,i) => <option key={i} value={chapter.seconds}>{clockLabel(playback.file!,chapter.seconds*playback.file!.fps)} · {chapter.label}</option>)}
        </select>
        </div>
      </>}
      {!isReplay && <div className="tl-live-quality" role="status" data-waiting={waitLabel ? 'true' : undefined}
        title={state.match?.playsFetchedAt ? '事件同步时间 ' + new Date(state.match.playsFetchedAt).toLocaleTimeString() : undefined}>
        {state.correction && <strong>{state.correction} · </strong>}
        {waitLabel && <strong>{waitLabel} · </strong>}
        {state.delay ? `延时 ${state.delay} 秒 · ` : ''}{state.review?'顶部为直播比分':pitch?'事件推演':'直播'} · {liveQuality(state)}
        {state.match && (state.match.lineups.home.dismissedCount || state.match.lineups.away.dismissedCount)
          ? ` · 场上 ${state.match.lineups.home.onField?.length ?? '–'} 对 ${state.match.lineups.away.onField?.length ?? '–'}` : null}
        {state.match && (state.match.lineups.home.lineupPending || state.match.lineups.away.lineupPending
          ? ' · 阵容待确认'
          : state.match.lineups.home.synthetic || state.match.lineups.away.synthetic ? ' · 示意阵容' : null)}
      </div>}
      {!minimal && state.eventsOpen && pitch && !isReplay && !buffering && <MatchEvents key={state.selectedId} match={state.match} />}

      {state.notice && <div role="status" className="tl-notice">{state.notice}</div>}
      {open && (
        <div className="tl-menu" role="menu" aria-label="直播与回放">
          <MatchList state={state} close={()=>setOpen(false)}/>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- pill */

function MatchPill({ floating=false }:{floating?:boolean}={}) {
  const [state, setState] = useState<LiveView>({ ...view });
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ right: number; bottom: number } | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setState({ ...view });
    return subscribe(() => setState({ ...view }));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const toggleMenu = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = pillRef.current?.getBoundingClientRect();
    if (rect) {
      setMenuPos({
        right: Math.max(8, window.innerWidth - rect.right),
        bottom: Math.max(8, window.innerHeight - rect.top + 8),
      });
    }
    void feed?.loadReplays();
    setOpen(true);
  };

  const isReplay = state.mode === 'replay' && playback.file !== null;
  if (state.hidden) return null;


  const selected = isReplay ? null : currentMatch(state);
  const offerDemo = !isReplay && !selected;
  const buffering = !isReplay && !!selected && !!state.delay && !state.match;
  const snapshot = state.snapshot;
  const clock = isReplay
    ? state.replayClock
    : buffering ? '缓冲中' : selected?.status.state==='pre'?'未开赛':(snapshot?.clockLabel ?? selected?.status.displayClock ?? "--");

  return (
    <div className={floating?'tl-dock tl-dock--floating':'tl-dock'} ref={pillRef}>
      <div className={`tl-pill${state.windowOpen ? '' : ' is-off'}`}>
        <button
          type="button"
          className="tl-pill__main"
          title={offerDemo ? '播放合成演示' : `${state.windowOpen ? '隐藏比赛小窗' : '显示比赛小窗'}（${BOSS_KEY.label} 一键隐藏/恢复）`}
          aria-pressed={offerDemo ? undefined : state.windowOpen}
          onClick={() => offerDemo ? void feed?.playReplay(':demo') : setWindowOpen(!state.windowOpen)}
        >
          <span className="tl-dot" />
          <span className="tl-clock">{!isReplay && state.delay > 0 ? `延时 ${state.delay}s · ` : ''}{clock}</span>
          {isReplay ? (
            <span className="tl-team">回放 · {state.replayTitle.slice(0, 18)}</span>
          ) : selected ? (
            <>
              <span className="tl-team">{selected.home.abbr}</span>
              <strong className="tl-score">
                {buffering ? '–' : selected.status.state==='pre'?'VS':`${snapshot?.score.home ?? selected.home.score ?? 0}–${snapshot?.score.away ?? selected.away.score ?? 0}`}
              </strong>
              <span className="tl-team">{selected.away.abbr}</span>
            </>
          ) : (
            <span className="tl-team">{state.scheduleUnavailable ? '赛事源暂不可用' : '暂无直播'} · 播放合成演示</span>
          )}
        </button>
        <button
          type="button"
          className="tl-pill__menu"
          title="切换直播 / 回放"
          aria-expanded={open}
          onClick={toggleMenu}
        >
          ▾
        </button>
      </div>

      {state.notice && !state.windowOpen && <span role="status">{state.notice}</span>}
      {state.replayError && !open && <span role="alert">{state.replayError}</span>}
      {open && menuPos && (
        <div
          className="tl-menu tl-menu--fixed"
          popover="manual"
          ref={showPillMenu}
          role="menu"
          aria-label="直播与回放"
          style={{ right: menuPos.right, bottom: menuPos.bottom }}
        >
          <MatchList state={state} close={()=>setOpen(false)}/>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- plugin */

// DSH 0.3 can show a draft composer before a session exists. The native
// dock slot is session-scoped, so keep a way into the calendar on that screen.
function MatchOverlay() {
  const [floating,setFloating]=useState(false);
  useEffect(()=>{
    const composer='[data-composer-dock]';
    const native='.tl-dock:not(.tl-dock--floating)';
    const sync=()=>setFloating(!!document.querySelector(composer) && !document.querySelector(native));
    const relevant=(node:Node)=>node instanceof Element &&
      (node.matches(composer+','+native) || !!node.querySelector(composer+','+native));
    const observer=new MutationObserver(records=>{
      for(const record of records) {
        if(Array.from(record.addedNodes).some(relevant) || Array.from(record.removedNodes).some(relevant)) {
          sync();
          break;
        }
      }
    });
    observer.observe(document.body,{childList:true,subtree:true});
    sync();
    return ()=>observer.disconnect();
  },[]);
  return <><MatchWindow/>{floating && <MatchPill floating/>}</>;
}

// The composer and shell overlay have separate stacking contexts in DSH.
function showPillMenu(node: HTMLDivElement | null) {
  if (node?.isConnected) node.showPopover?.();
}

export function apply(ctx: any) {
  const style = document.createElement('style');
  style.id = 'dsh-touchline-widget';
  style.textContent = widgetCss;
  document.head.append(style);

  feed = new LiveFeed();
  feed.start();

  /* Boss key: one stroke hides the window and the pill; the same stroke brings
     the previous state back. It stays out of localStorage on purpose. */
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isBossCombo(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    saveProgress();
    update({ hidden: !view.hidden,notice:undefined });
  };
  window.addEventListener('keydown', onKeyDown, true);

  ctx.slots.inject('shell.overlay', () =>
    ctx.slots.register(
      { name: 'shell.overlay', id: 'touchline-window', order: 40, label: () => 'Touchline' },
      MatchOverlay,
    ),
  );

  ctx.slots.inject('conversation.composer.dock', () =>
    ctx.slots.register(
      { name: 'conversation.composer.dock', id: 'touchline-pill', order: 20, label: () => 'Touchline' },
      MatchPill,
    ),
  );

  ctx.effect(() => () => {
    window.removeEventListener('keydown', onKeyDown, true);
    style.remove();
    feed?.dispose();
    feed = null;
  });
}

export const inject = ['slots'];
