import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: ['plugin/index.js'], bundle: true, write: false, platform: 'node', format: 'cjs',
  define: { 'import.meta.url': JSON.stringify(new URL('../plugin/index.js', import.meta.url).href) },
  plugins: [{ name: 'offline-source', setup(build) {
    build.onResolve({ filter: /host\/sources\/index\.js$/ }, () => ({ path: 'source', namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents:
      'export const getSource=()=>globalThis.source; export const listSources=()=>[globalThis.source];' }));
  } }],
});
function setup(loader, admit = () => ({ peer: { principal: { kind: 'owner' } } }), clock = Date) {
  const source = { id: 'test', capabilities: { coordinates: true }, getScoreboard: loader, getMatch: loader,
    ...(typeof loader === 'object' ? loader : {}) };
  const sandbox = vm.createContext({ module: { exports: {} }, require: createRequire(import.meta.url), source, console, URL, Buffer, Date: clock });
  vm.runInContext(bundle.outputFiles[0].text, sandbox);
  return () => {
    const routes = new Map(); const effects = [];
    sandbox.module.exports.apply({ connection: { admit }, webServer: { register(route) {
      assert.equal(route.auth, 'required');
      assert.ok(!routes.has(route.path)); routes.set(route.path, route.handler);
      return () => routes.delete(route.path);
    } }, effect(fn) { effects.push(fn()); } });
    return { routes, dispose() { effects.splice(0).forEach(fn => fn()); }, async get(name, params = '') {
      let status, body;
      await routes.get('/api/touchline/' + name)({ method: 'GET', url: '/api/touchline/' + name + '?date=20261110&id=123456' + params }, {
        writeHead(code) { status = code; }, end(text) { body = JSON.parse(text); },
      });
      return { status, body };
    } };
  };
}
const board = id => ({ matches: [{ id, status: { state: 'in' } }, { id: 'finished', status: { state: 'post' } }] });

test('adjacent live boards share cache, keep overnight games and prefer a newer final result', async()=>{
  const days=[];
  const host=setup(async date=>{
    days.push(date);
    if(date==='20261110') return board('same');
    return {matches:[...board('same').matches,...board('overnight').matches,{id:'finished',status:{state:'in'}}]};
  })();
  const {body}=await host.get('live','&adjacent=1');
  assert.deepEqual(body.matches.map(m=>m.id),['same','overnight']);
  await host.get('live','&adjacent=1');
  assert.deepEqual(days,['20261110','20261109']);
  host.dispose();
  const partial=setup(async date=>{
    if (date==='20261110') throw Error('offline');
    return board('still-live');
  })();
  const result=await partial.get('live','&adjacent=1');
  assert.equal(result.body.stale,true);
  assert.equal(result.body.matches[0].id,'still-live');
  partial.dispose();
});

test('score is independent of pending plays; revisions repair edits, removals and unknown cursors', async () => {
  let now = 0, summaries = 0, resolve;
  class Clock extends Date { static now() { return now; } }
  const host = setup({
    getMatchSummary: async () => ({league:{slug:'test'},away:{id:'a'},splitPlays:true,score:++summaries}),
    getMatchPlays: () => new Promise(done => {resolve = done;}),
  },undefined,Clock)();
  const score = () => host.get('match','&part=score');
  const events = (since='') => host.get('match','&part=plays&since='+since);
  assert.equal((await score()).body.score,1);
  const pending = events();
  now = 5000;
  assert.equal((await score()).body.score,2);
  resolve([{id:'a'}, {id:'b'}, {id:'c'}]);
  const first = (await pending).body;
  assert.equal(first.count,3);
  const edited = events(first.revision);
  resolve([{id:'a'},{id:'b',x:50}]);
  const second = (await edited).body;
  assert.equal(second.offset,1);
  assert.equal(second.base,first.revision);
  assert.deepEqual(second.plays,[{id:'b',x:50}]);
  assert.equal((await events('lost')).body.plays.length,2);
  assert.equal((await events(second.revision)).body.plays.length,0);
  now = 10000;
  const trimmed = events(second.revision);
  resolve([{id:'a'}]);
  const third = (await trimmed).body;
  assert.equal(third.offset,1);
  assert.equal(third.count,1);
  assert.deepEqual(third.plays,[]);
  assert.equal(summaries,2);
  host.dispose();
});

test('a slow match fetch does not consume the next poll; concurrent reads share it and errors keep the previous timestamp', async () => {
  let now = 0, fail = false;
  const starts = [];
  class Clock extends Date {
    constructor() { super(now); }
    static now() { return now; }
  }
  const host = setup(async () => {
    starts.push(now);
    now += 3000;
    if (fail) throw Error('offline');
    return { status: { state: 'in' }, revision: starts.length };
  }, undefined, Clock)();
  const first = await host.get('match');
  assert.equal(Date.parse(first.body.fetchedAt), 3000);
  assert.equal((await host.get('match')).body.cached, true);
  now = 5000;
  const pair = await Promise.all([host.get('match'), host.get('match')]);
  assert.deepEqual(starts, [0, 5000]);
  assert.deepEqual(pair.map(r => r.body.revision), [2, 2]);
  now = 10000;
  fail = true;
  const stale = await host.get('match');
  assert.equal(stale.body.stale, true);
  assert.equal(stale.body.fetchedAt, pair[0].body.fetchedAt);
  fail = false;
  now = 20000;
  assert.equal((await host.get('match')).body.revision, 4);
  host.dispose();
});

test('match TTL runs from request start while schedule TTL runs from completion', async () => {
  let now = 0;
  class Clock extends Date {
    constructor() { super(now); }
    static now() { return now; }
  }
  for (const latency of [500, 1500, 3000, 4500, 6000]) {
    const host = setup(async () => {
      now += latency;
      return board('sample');
    }, undefined, Clock)();
    for (let poll = 0; poll < 12; poll++) {
      const result = await host.get('match');
      assert.equal(result.body.cached, false, 'latency ' + latency + ', poll ' + poll);
      now += Math.max(1000, 5000 - latency);
    }
    await host.get('live');
    now += 19999;
    assert.equal((await host.get('scoreboard')).body.cached, true);
    now++;
    assert.equal((await host.get('scoreboard')).body.cached, false);
    host.dispose();
  }
});

test('host removes all routes and re-enable reads fresh data', async () => {
  let calls = 0;
  const mount = setup(async () => board(String(++calls)));
  const first = mount(); assert.equal(first.routes.size, 7);
  assert.equal((await first.get('health')).body.ok, true);
  assert.equal((await first.get('live')).body.matches.length, 1);
  assert.equal((await first.get('scoreboard')).body.cached, true);
  assert.equal(calls, 1); first.dispose(); assert.equal(first.routes.size, 0);
  const second = mount();
  assert.equal((await second.get('live')).body.matches[0].id, '2');
  second.dispose();
});

test('pending request from disabled host cannot populate re-enabled cache', async () => {
  const pending = [];
  const mount = setup(() => new Promise(resolve => pending.push(resolve)));
  const first = mount(); const oldRequest = first.get('live'); first.dispose();
  const second = mount(); const newRequest = second.get('live');
  assert.equal(pending.length, 2);
  pending[1](board('new')); assert.equal((await newRequest).body.matches[0].id, 'new');
  pending[0](board('old')); await oldRequest;
  assert.equal((await second.get('live')).body.matches[0].id, 'new');
  assert.equal(pending.length, 2); second.dispose();
});

test('concurrent live and scoreboard requests share one upstream read', async () => {
  let finish, calls = 0;
  const mount = setup(() => { calls++; return new Promise(resolve => { finish = resolve; }); });
  const host = mount(); const live = host.get('live'); const scoreboard = host.get('scoreboard');
  assert.equal(calls, 1); finish(board('shared'));
  assert.equal((await live).body.matches.length, 1);
  assert.equal((await scoreboard).body.matches.length, 2); host.dispose();
});


test('all HTTP routes fail closed before accessing provider or local replay data', async () => {
  for (const admit of [()=>({rejection:401}),()=>({rejection:403}),()=>({peer:{principal:{kind:'guest'}}}),()=>undefined,()=>{throw Error('unavailable')}]) {
    let calls=0;const host=setup(async()=>{calls++;return board('secret')},admit)();
    for(const name of ['health','sources','live','scoreboard','match','replays','replay']) {
      const response=await host.get(name);assert.ok([401,403].includes(response.status));assert.equal(Object.keys(response.body).join(','),'error');
    }
    assert.equal(calls,0);host.dispose();
  }
});

test('modern web server routes require authentication and accept only the admitted owner', async () => {
  const host = setup(async () => board('published'), () => { throw Error('legacy API'); })();
  const handler = host.routes.get('/api/touchline/health');
  for (const [kind, expected] of [['owner', 200], ['guest', 403]]) {
    let status;
    await handler({ method: 'GET' }, { writeHead(code) { status = code; }, end() {} }, { principal: { kind } });
    assert.equal(status, expected);
  }
  host.dispose();
});
