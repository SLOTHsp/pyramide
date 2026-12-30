'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServer } = require('../server');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function boot() {
  let offset = 0;
  const server = createServer({ clock: () => Date.now() + offset, pingMs: 50 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body, raw) => {
    const res = await fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw ?? JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  return { server, base, post, skip: ms => (offset += ms), close: () => server.shutdown() };
}

/** Client temps réel minimal. */
function listen(base, session) {
  const client = { events: [], state: null, closed: false };
  client.request = http.get(`${base}/api/flux?${new URLSearchParams(session)}`, res => {
    let buffer = '';
    res.setEncoding('utf8');
    res.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const name = /^event: (.*)$/m.exec(block)?.[1];
        if (!name) continue;
        const data = JSON.parse(/^data: (.*)$/m.exec(block)[1]);
        client.events.push({ name, data });
        if (name === 'etat') client.state = data;
      }
    });
    res.on('end', () => (client.closed = true));
  });
  client.request.on('error', () => (client.closed = true));
  return client;
}

async function until(condition, label) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await sleep(10);
  }
  assert.fail(`délai dépassé : ${label}`);
}

test('partie complète par le réseau avec trois joueurs', async t => {
  const s = await boot();
  t.after(s.close);

  const host = (await s.post('/api/creer', { name: 'Ana' })).data;
  assert.match(host.code, /^[A-Z2-9]{4}$/);
  const bob = (await s.post('/api/rejoindre', { code: host.code.toLowerCase(), name: 'Bob' })).data;
  const cleo = (await s.post('/api/rejoindre', { code: ` ${host.code} `, name: 'Cléo' })).data;
  const [a, b, c] = [host, bob, cleo].map(p => listen(s.base, p));
  await until(() => a.state?.players.every(p => p.online) && b.state && c.state, 'tout le monde en ligne');
  await until(() => a.events.some(e => e.name === 'ping'), 'signal de vie');

  const act = (who, type, extra) => s.post('/api/action', { ...who, type, ...extra });

  assert.equal((await act(bob, 'lancer')).status, 400);
  assert.equal((await act(host, 'options', { floors: 2 })).status, 200);
  assert.equal((await act(host, 'lancer')).status, 200);
  await until(() => c.state.phase === 'memo', 'donne reçue');
  assert.equal(c.state.you.hand.length, 4);
  for (const p of [host, bob, cleo]) await act(p, 'memorise');

  for (let i = 0; i < 3; i++) {
    s.skip(10_000);
    assert.equal((await act(host, 'retourner', { expected: i })).status, 200);
    if (i === 0) {
      await act(bob, 'regarder', { slots: [1] });
      await until(() => a.state.events.some(e => e.kind === 'regard'), 'notification');
      await act(cleo, 'montrer', { slots: [0, 2] });
      await until(() => a.state.reveals.length === 1 && b.state.reveals.length === 1, 'révélation');
      assert.deepEqual(a.state.reveals[0].cards, b.state.reveals[0].cards);
      assert.equal(a.state.you.peek, null);
    }
  }
  s.skip(10_000);
  assert.equal((await act(host, 'suite', { phase: 'jeu' })).status, 200);
  assert.equal((await act(host, 'suite', { phase: 'jeu' })).data.code, 'perime');
  await act(bob, 'reciter', { slot: 0 });
  await until(() => c.state.players[1].cards?.[0], 'récitation visible');
  await act(host, 'suite', { phase: 'recitation' });
  await act(host, 'salon');
  await until(() => b.state.phase === 'salon', 'retour au salon');

  // Exclusion : le flux est fermé et le jeton ne vaut plus rien.
  const bobId = b.state.you.id;
  await act(host, 'exclure', { target: bobId });
  await until(() => b.closed, 'flux fermé');
  assert.ok(b.events.some(e => e.name === 'sorti'));
  assert.equal((await act(bob, 'present')).status, 401);

  // Quitter transmet le rôle d’hôte ; le dernier départ supprime la partie.
  assert.equal((await act(host, 'quitter')).data.state, null);
  await until(() => c.state.hostId === c.state.you.id, 'nouvel hôte');
  await act(cleo, 'quitter');
  assert.equal(s.server.rooms.size, 0);
});

test('déconnexion, reprise de l’hôte et retour', async t => {
  const s = await boot();
  t.after(s.close);
  const host = (await s.post('/api/creer', { name: 'Ana' })).data;
  const bob = (await s.post('/api/rejoindre', { code: host.code, name: 'Bob' })).data;
  const a = listen(s.base, host);
  const b = listen(s.base, bob);
  await until(() => b.state?.players.every(p => p.online), 'en ligne');

  const second = listen(s.base, host);                 // deuxième onglet
  await until(() => second.state, 'second onglet');
  a.request.destroy();
  await sleep(100);
  assert.equal(b.state.players[0].online, true);

  second.request.destroy();
  await until(() => b.state.players[0].online === false, 'hôte hors ligne');
  assert.equal(b.state.canClaimHost, false);
  s.skip(30_000);
  assert.equal((await s.post('/api/action', { ...bob, type: 'hote' })).data.state.hostId, b.state.you.id);

  // Reprise avec le jeton : même joueur, pas de doublon.
  const again = (await s.post('/api/rejoindre', { code: host.code, name: 'peu importe', token: host.token })).data;
  assert.equal(again.token, host.token);
  // Reprise sans jeton (autre navigateur) : l'ancien jeton est annulé.
  const moved = (await s.post('/api/rejoindre', { code: host.code, name: 'ana' })).data;
  assert.notEqual(moved.token, host.token);
  const etat = await fetch(`${s.base}/api/etat?${new URLSearchParams(host)}`);
  assert.equal(etat.status, 401);
});

test('requêtes malveillantes ou cassées', async t => {
  const s = await boot();
  t.after(s.close);
  const host = (await s.post('/api/creer', { name: 'Ana' })).data;

  assert.equal((await s.post('/api/creer', null, '{cassé')).status, 400);
  assert.equal((await s.post('/api/creer', null, 'null')).status, 400);
  assert.equal((await s.post('/api/creer', null, '[1]')).status, 400);
  assert.equal((await s.post('/api/creer', { name: { toString: 1 } })).status, 400);
  assert.equal((await s.post('/api/rejoindre', { code: 'ZZZZ', name: 'x' })).status, 404);
  assert.equal((await s.post('/api/rejoindre', { code: { toString: 'x' }, name: 'x' })).status, 404);
  for (const type of ['__proto__', 'constructor', 'toString', undefined]) {
    assert.equal((await s.post('/api/action', { ...host, type })).status, 400);
  }
  assert.equal((await s.post('/api/action', { code: host.code, token: 'faux', type: 'lancer' })).status, 401);
  await assert.doesNotReject(s.post('/api/creer', { name: 'x'.repeat(5000) }).catch(() => {}));

  for (const path of ['/../server.js', '/%2e%2e/server.js', '/..%2fserver.js', '/src/game.js', '/server.js']) {
    const status = await new Promise(resolve => {
      http.get({ host: '127.0.0.1', port: s.server.address().port, path }, r => { r.resume(); resolve(r.statusCode); });
    });
    assert.equal(status, 404, path);
  }
  for (const path of ['//', '//[', 'http://[']) {
    const status = await new Promise(resolve => {
      const req = http.get({ host: '127.0.0.1', port: s.server.address().port, path }, r => { r.resume(); resolve(r.statusCode); });
      req.on('error', () => resolve('erreur'));
    });
    assert.ok(status === 400 || status === 404, `${path} -> ${status}`);
  }
  assert.equal((await fetch(s.base + '/sante')).status, 200);
  const page = await fetch(s.base + '/?partie=ABCD');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await fetch(s.base + '/cartes/coeurs/01_A_coeur.png')).headers.get('content-type'), 'image/png');
  assert.equal((await fetch(s.base + '/sante')).status, 200);
});

test('les parties abandonnées sont effacées', async t => {
  const s = await boot();
  t.after(s.close);
  await s.post('/api/creer', { name: 'Ana' });
  s.server.sweep();
  assert.equal(s.server.rooms.size, 1);
  s.skip(4 * 60 * 60 * 1000);
  s.server.sweep();
  assert.equal(s.server.rooms.size, 0);
});

test('prêt par le réseau : la carte se retourne dès que le dernier est prêt', async t => {
  const s = await boot();
  t.after(s.close);
  const host = (await s.post('/api/creer', { name: 'Ana' })).data;
  const bob = (await s.post('/api/rejoindre', { code: host.code, name: 'Bob' })).data;
  const a = listen(s.base, host);
  const b = listen(s.base, bob);
  await until(() => a.state?.players.every(p => p.online) && b.state, 'en ligne');
  const act = (who, type, extra) => s.post('/api/action', { ...who, type, ...extra });

  await act(host, 'options', { floors: 2 });
  await act(host, 'lancer');
  await act(host, 'retourner', { expected: 0 });
  await until(() => b.state.flipped === 1, 'première carte');

  assert.equal((await act(bob, 'pret', { expected: 1, value: true })).status, 400);   // trop tôt : « Regarde d'abord »
  s.skip(2000);
  assert.equal((await act(bob, 'pret', { expected: 1, value: true })).status, 200);
  await until(() => a.state.players[1].ready, 'prêt de Bob visible');
  assert.equal(a.state.flipped, 1);
  assert.equal((await act(host, 'pret', { expected: 1, value: true })).status, 200);
  await until(() => a.state.flipped === 2 && b.state.flipped === 2, 'retournement automatique');
  assert.ok(a.state.players.every(p => !p.ready) && !b.state.you.ready);

  // Un « prêt » arrivé en retard ne compte pas pour la carte d'après.
  const late = await act(bob, 'pret', { expected: 1, value: true });
  assert.equal(late.data.code, 'perime');

  // Le dernier joueur non prêt se déconnecte : la carte se retourne.
  s.skip(2000);
  await act(host, 'pret', { expected: 2, value: true });
  assert.equal(a.state.flipped, 2);
  b.request.destroy();
  await until(() => a.state.flipped === 3, 'retournement à la déconnexion');
  assert.equal((await act(host, 'pret', { expected: 3, value: true })).status, 400);   // plus de carte à retourner
});

test('réaction reçue par toute la table, sans nouvel état', async t => {
  const s = await boot();
  t.after(s.close);
  const host = (await s.post('/api/creer', { name: 'Ana', avatar: { animal: 4, color: 2 } })).data;
  const bob = (await s.post('/api/rejoindre', { code: host.code, name: 'Bob', avatar: { animal: 4, color: 2 } })).data;
  const other = (await s.post('/api/creer', { name: 'Zoé' })).data;
  const [a, b, z] = [host, bob, other].map(p => listen(s.base, p));
  await until(() => a.state?.players.every(p => p.online) && b.state && z.state, 'en ligne');
  assert.deepEqual(a.state.players[0].avatar, { animal: 4, color: 2 });
  assert.notEqual(a.state.players[1].avatar.animal, 4);
  const { version } = a.state;
  assert.equal((await s.post('/api/action', { ...bob, type: 'reagir', reaction: 1 })).status, 200);
  const got = c => c.events.filter(e => e.name === 'reaction').map(e => e.data);
  await until(() => got(a).length === 1 && got(b).length === 1, 'réaction reçue');
  assert.deepEqual(got(a)[0], { playerId: b.state.you.id, reaction: 1 });
  assert.equal(got(z).length, 0);                                               // pas dans une autre partie
  assert.equal(a.state.version, version);
  assert.equal((await s.post('/api/action', { ...bob, type: 'reagir', reaction: 1 })).data.code, 'perime');
  assert.equal((await s.post('/api/action', { ...bob, type: 'avatar', animal: 4 })).status, 400);
  assert.equal((await s.post('/api/action', { ...bob, type: 'avatar', animal: 9, color: 0 })).status, 200);
  await until(() => a.state.players[1].avatar.animal === 9, 'nouvel avatar visible');
});
