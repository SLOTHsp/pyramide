'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const g = require('../src/game');

const L = g.LIMITS;
let now = 1_000_000;
const tick = (ms = 60_000) => (now += ms);

function table(n = 3) {
  const { room, player } = g.createRoom('TEST', 'Hôte', tick());
  for (let i = 1; i < n; i++) g.join(room, `Joueur${i}`, now);
  return { room, host: player.id, ids: room.players.map(p => p.id) };
}
function started(n = 3, floors = 3) {
  const t = table(n);
  g.setOptions(t.room, t.host, { floors });
  g.start(t.room, t.host);
  return t;
}
const flipAll = ({ room, host }) => {
  const total = room.pyramid.flat().length;
  while (room.flipped < total) g.flip(room, host, room.flipped, tick());
};
const refuses = (fn, pattern) => assert.throws(fn, e => e instanceof g.GameError && (!pattern || pattern.test(e.message)));

test('chaque carte du paquet a son image', () => {
  assert.equal(new Set(g.DECK).size, 52);
  for (const card of g.DECK) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'cartes', `${card}.png`)), card);
  }
});

test('taille maximale de la pyramide selon le nombre de joueurs', () => {
  assert.deepEqual([2, 3, 4, 5, 6, 7, 8].map(n => g.maxFloorsFor(n, 1)), [8, 8, 8, 7, 7, 6, 5]);
  for (const decks of [2, 3, 4]) {
    assert.ok([2, 3, 4, 5, 6, 7, 8].every(n => g.maxFloorsFor(n, decks) === 8));
  }
});

test('la donne utilise des cartes toutes différentes, pour toutes les tailles', () => {
  for (let players = 2; players <= 8; players++) {
    for (let floors = 2; floors <= g.maxFloorsFor(players, 1); floors++) {
      const { room } = started(players, floors);
      const cards = [...room.players.flatMap(p => p.hand), ...room.pyramid.flat()];
      assert.equal(cards.length, 4 * players + floors * (floors + 1) / 2);
      assert.equal(new Set(cards).size, cards.length);
      assert.ok(cards.every(c => g.DECK.includes(c)));
      assert.deepEqual(room.pyramid.map(r => r.length), Array.from({ length: floors }, (_, i) => floors - i));
    }
  }
});

const strength = card => {
  const [, rank, suit] = card.split('/')[1].split('_');
  return '2 3 4 5 6 7 8 9 10 J Q K A'.split(' ').indexOf(rank) * 4 +
    ['trefle', 'carreau', 'coeur', 'pique'].indexOf(suit);
};

test('par défaut, chaque main est rangée du 2 à l’As', () => {
  for (let i = 0; i < 300; i++) {
    const { room } = started(8, 2);
    for (const p of room.players) {
      const values = p.hand.map(strength);
      assert.deepEqual(values, values.slice().sort((a, b) => a - b), p.hand.join(' '));
    }
  }
});

test('ranger sa main : seulement ses cartes, seulement pendant la mémorisation', () => {
  const t = started(3);
  const [, p, other] = t.room.players;
  const wanted = p.hand.slice().reverse();
  g.arrange(t.room, p.id, wanted);
  g.arrange(t.room, p.id, wanted);                           // répétée : même résultat
  assert.deepEqual(p.hand, wanted);
  assert.deepEqual(g.view(t.room, p.id, now).you.hand, wanted);
  for (const bad of [null, 'x', [], wanted.slice(1), [...wanted, wanted[0]],
    [wanted[0], wanted[0], wanted[2], wanted[3]], [other.hand[0], ...wanted.slice(1)]]) {
    refuses(() => g.arrange(t.room, p.id, bad), /impossible/);
  }
  assert.deepEqual(p.hand, wanted);
  g.memorized(t.room, p.id);
  refuses(() => g.arrange(t.room, p.id, wanted), /Trop tard/);
  g.flip(t.room, t.host, 0, tick());
  refuses(() => g.arrange(t.room, other.id, other.hand), /Trop tard/);
  g.reveal(t.room, p.id, [0], tick());                       // la place suit le nouvel ordre
  assert.equal(g.view(t.room, other.id, now).reveals[0].cards[0].card, wanted[0]);
});

test('prénoms : nettoyage, longueur et doublons', () => {
  assert.equal(g.cleanName('  Léa ​\n Martin  '), 'Léa Martin');
  refuses(() => g.cleanName('   '));
  refuses(() => g.cleanName('x'.repeat(17)));
  refuses(() => g.cleanName(42));
  const { room } = table(2);
  refuses(() => g.join(room, 'joueur1', now), /déjà pris/);
});

test('un joueur déconnecté reprend sa place, et l’ancien accès est coupé', () => {
  const { room } = started(3);
  const p = room.players[1];
  const old = p.token;
  p.online = false; p.offlineSince = now;
  refuses(() => g.join(room, p.name, now + 1000));
  const back = g.join(room, p.name.toUpperCase(), now + L.reclaimAfterMs);
  assert.equal(back.id, p.id);
  assert.notEqual(back.token, old);
  assert.equal(g.findByToken(room, old), undefined);
});

test('salon : limites de joueurs, réglages réservés à l’hôte', () => {
  const { room, host, ids } = table(8);
  refuses(() => g.join(room, 'Neuvième', now), /complète/);
  refuses(() => g.setOptions(room, ids[1], { floors: 3 }), /hôte/);
  refuses(() => g.setOptions(room, host, { floors: 6 }));
  refuses(() => g.setOptions(room, host, { floors: 1 }));
  refuses(() => g.setOptions(room, host, { floors: 2.5 }));
  refuses(() => g.setOptions(room, host, { recitation: 'oui' }));
  refuses(() => g.start(room, ids[1]), /hôte/);
  const solo = table(1);
  refuses(() => g.start(solo.room, solo.host), /2 joueurs/);
});

test('le nombre d’étages s’adapte quand des joueurs arrivent', () => {
  const t = table(2);
  g.setOptions(t.room, t.host, { floors: 8 });
  for (let i = 2; i < 8; i++) g.join(t.room, `N${i}`, now);
  assert.equal(g.view(t.room, t.host, now).options.floors, 5);
  g.start(t.room, t.host);
  assert.equal(t.room.pyramid.length, 5);
});

test('partie commencée : plus de nouveaux joueurs', () => {
  const { room } = started(2);
  refuses(() => g.join(room, 'Retardataire', now), /déjà commencé/);
});

test('secret : un joueur ne reçoit jamais les cartes des autres ni la pyramide cachée', () => {
  const t = started(4, 4);
  const leaks = (viewerIndex) => {
    const viewer = t.room.players[viewerIndex];
    const text = JSON.stringify(g.view(t.room, viewer.id, now));
    const visible = new Set(t.room.pyramid.flat().slice(0, t.room.flipped));
    if (t.room.phase === 'memo' && !viewer.memorized) viewer.hand.forEach(c => visible.add(c));
    return g.DECK.filter(c => text.includes(c) && !visible.has(c));
  };
  for (let i = 0; i < 4; i++) assert.deepEqual(leaks(i), []);
  g.memorized(t.room, t.ids[0]);
  assert.equal(g.view(t.room, t.ids[0], now).you.hand, null);
  assert.deepEqual(leaks(0), []);
  g.flip(t.room, t.host, 0, tick());
  for (let i = 0; i < 4; i++) {
    assert.equal(g.view(t.room, t.ids[i], now).you.hand, null);
    assert.deepEqual(leaks(i), []);
  }
  // Les jetons des autres ne sortent jamais du serveur.
  const text = JSON.stringify(g.view(t.room, t.ids[1], now));
  assert.ok(t.room.players.every(p => !text.includes(p.token)));
});

test('la pyramide se retourne de bas en haut, une carte à la fois', () => {
  const t = started(2, 3);
  const order = [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [2, 0]];
  order.forEach(([row, col], i) => {
    g.flip(t.room, t.host, i, tick());
    const v = g.view(t.room, t.host, now);
    assert.deepEqual([v.current.row, v.current.col], [row, col]);
    assert.equal(v.pyramid.flat().filter(Boolean).length, i + 1);
  });
  refuses(() => g.flip(t.room, t.host, 6, tick()), /Toute la pyramide/);
});

test('un double appui ne retourne qu’une carte', () => {
  const t = started();
  g.flip(t.room, t.host, 0, tick());
  refuses(() => g.flip(t.room, t.host, 0, tick()));
  refuses(() => g.flip(t.room, t.host, 1, t.room.lastFlipAt + 10), /Attends/);
  refuses(() => g.flip(t.room, t.ids[1], 1, tick()), /hôte/);
  assert.equal(t.room.flipped, 1);
});

test('regarder : payant, annoncé sans dévoiler, temporaire', () => {
  const t = started(3);
  refuses(() => g.peek(t.room, t.ids[1], [0], now), /mémoriser/);
  g.memorized(t.room, t.ids[1]);
  g.peek(t.room, t.ids[1], [2, 0], tick());
  const p = t.room.players[1];
  const mine = g.view(t.room, p.id, now).you.peek;
  assert.deepEqual(mine.cards, [{ slot: 0, card: p.hand[0] }, { slot: 2, card: p.hand[2] }]);
  const other = g.view(t.room, t.ids[2], now);
  assert.equal(other.you.peek, null);
  const event = other.events.at(-1);
  assert.match(event.text, /Joueur1 a regardé 2 cartes : 2 gorgées/);
  assert.ok(p.hand.every(c => !JSON.stringify(other.events).includes(c)));
  refuses(() => g.peek(t.room, p.id, [1], now + 100), /Cache/);
  assert.equal(g.view(t.room, p.id, now + L.peekMs).you.peek, null);
  g.hidePeek(t.room, p.id);
  g.peek(t.room, p.id, [1], now + 200);
  assert.match(t.room.events.at(-1).text, /1 carte : 1 gorgée$/);
});

test('sélections invalides refusées', () => {
  const t = started();
  g.flip(t.room, t.host, 0, tick());
  for (const slots of [[], [4], [-1], [0, 0], [0.5], ['0'], null, 'x', [0, 1, 2, 3, 0]]) {
    refuses(() => g.peek(t.room, t.host, slots, now));
    refuses(() => g.reveal(t.room, t.host, slots, now));
  }
});

test('montrer : visible de tous, seulement les cartes choisies, puis la main est conservée', () => {
  const t = started(3);
  refuses(() => g.reveal(t.room, t.ids[1], [0], now));        // avant la première carte
  g.flip(t.room, t.host, 0, tick());
  const p = t.room.players[1];
  const hand = p.hand.slice();
  g.reveal(t.room, p.id, [3], tick());
  for (const id of t.ids) {
    const v = g.view(t.room, id, now);
    assert.deepEqual(v.reveals[0].cards, [{ slot: 3, card: hand[3] }]);
    const text = JSON.stringify(v);
    assert.ok(hand.slice(0, 3).every(c => !text.includes(c) || t.room.pyramid.flat().includes(c)));
  }
  g.reveal(t.room, p.id, [1], tick(500));                     // ajout, sans retirer la première
  assert.deepEqual(t.room.reveals[0].slots, [1, 3]);
  refuses(() => g.hideReveal(t.room, p.id, p.id, now), /temps/);
  refuses(() => g.hideReveal(t.room, t.ids[2], p.id, tick(10)), /Seuls/);
  refuses(() => g.flip(t.room, t.host, 1, t.room.reveals[0].at + 100), /Attends/);
  g.hideReveal(t.room, p.id, p.id, tick(4000));
  assert.equal(t.room.reveals.length, 0);
  assert.deepEqual(p.hand, hand);
  assert.ok(t.room.events.every(e => hand.every(c => !e.text.includes(c))));
});

test('doubles et plusieurs joueurs en même temps, effacés à la carte suivante', () => {
  const t = started(3);
  g.flip(t.room, t.host, 0, tick());
  g.reveal(t.room, t.ids[1], [0, 1], tick());
  g.reveal(t.room, t.ids[2], [2], now);
  assert.equal(g.view(t.room, t.host, now).reveals.length, 2);
  g.flip(t.room, t.host, 1, tick());
  assert.equal(t.room.reveals.length, 0);
});

test('récitation puis fin, puis retour au salon', () => {
  const t = started(2, 2);
  g.flip(t.room, t.host, 0, tick());
  refuses(() => g.advance(t.room, t.host, tick()), /reste des cartes/);
  flipAll(t);
  g.advance(t.room, t.host, tick());
  assert.equal(t.room.phase, 'recitation');
  refuses(() => g.peek(t.room, t.host, [0], now));
  refuses(() => g.reveal(t.room, t.host, [0], now));
  g.recite(t.room, t.ids[1], 2);
  const seen = g.view(t.room, t.host, now).players[1].cards;
  assert.deepEqual(seen, [null, null, t.room.players[1].hand[2], null]);
  refuses(() => g.recite(t.room, t.ids[1], 7));
  g.advance(t.room, t.host, tick());
  assert.equal(t.room.phase, 'fin');
  assert.ok(g.view(t.room, t.ids[1], now).players.every(p => p.cards.every(Boolean)));
  g.backToLobby(t.room, t.host);
  assert.equal(t.room.phase, 'salon');
  assert.ok(t.room.players.every(p => p.hand.length === 0 && !p.memorized && p.shown.size === 0));
  g.start(t.room, t.host);
  assert.equal(t.room.round, 2);
});

test('sans récitation, la partie se termine directement', () => {
  const t = table(2);
  g.setOptions(t.room, t.host, { floors: 2, recitation: false });
  g.start(t.room, t.host);
  flipAll(t);
  g.advance(t.room, t.host, tick());
  assert.equal(t.room.phase, 'fin');
});

test('départs, exclusion et changement d’hôte', () => {
  const t = started(4);
  g.flip(t.room, t.host, 0, tick());
  g.reveal(t.room, t.ids[1], [0], tick());
  g.kick(t.room, t.host, t.ids[1]);
  assert.equal(t.room.reveals.length, 0);
  refuses(() => g.kick(t.room, t.ids[2], t.ids[3]), /hôte/);
  refuses(() => g.kick(t.room, t.host, t.host));
  g.leave(t.room, t.host);
  assert.equal(t.room.hostId, t.ids[2]);
  refuses(() => g.view(t.room, t.host, now));
  g.view(t.room, t.ids[2], now);

  const [host, other] = t.room.players;
  host.online = false; host.offlineSince = now;
  refuses(() => g.claimHost(t.room, other.id, now + 1000));
  g.claimHost(t.room, other.id, now + L.claimHostAfterMs);
  assert.equal(t.room.hostId, other.id);
});

test('le journal reste limité', () => {
  const t = started(2);
  g.memorized(t.room, t.host);
  for (let i = 0; i < 100; i++) { g.peek(t.room, t.host, [0], tick()); }
  assert.equal(t.room.events.length, L.events);
});

const online = room => room.players.forEach(p => { p.online = true; });

test('prêt : la carte suivante se retourne quand le dernier joueur est prêt', () => {
  const t = started(3, 3);
  online(t.room);
  const [a, b, c] = t.ids;
  refuses(() => g.setReady(t.room, a, 0, true, tick()), /moment/);            // pas encore en jeu
  g.flip(t.room, t.host, 0, tick());
  refuses(() => g.setReady(t.room, a, 1, true, t.room.lastFlipAt + 100), /Regarde/);
  g.setReady(t.room, a, 1, true, tick());
  g.setReady(t.room, b, 1, true, now);
  assert.equal(g.autoFlip(t.room, now), false);
  assert.deepEqual(g.view(t.room, c, now).players.map(p => p.ready), [true, true, false]);
  g.setReady(t.room, b, 1, false, now);                                          // on peut annuler
  g.setReady(t.room, c, 1, true, now);
  assert.equal(g.autoFlip(t.room, now), false);
  g.setReady(t.room, b, 1, true, now);
  assert.equal(g.autoFlip(t.room, tick(10)), true);
  assert.equal(t.room.flipped, 2);
  assert.ok(t.room.players.every(p => !p.ready));
  assert.equal(g.autoFlip(t.room, now), false);                                  // rien à refaire
});

test('prêt : demandes périmées, invalides ou hors jeu refusées', () => {
  const t = started(2, 2);
  online(t.room);
  g.flip(t.room, t.host, 0, tick());
  refuses(() => g.setReady(t.room, t.ids[1], 0, true, tick()), /changé/);      // arrivée après la carte suivante
  refuses(() => g.setReady(t.room, t.ids[1], 1, 'oui', now));
  refuses(() => g.setReady(t.room, t.ids[1], 1, undefined, now));
  assert.ok(t.room.players.every(p => !p.ready));
  for (let i = 1; i < 3; i++) g.flip(t.room, t.host, i, tick());
  refuses(() => g.setReady(t.room, t.ids[1], 3, true, tick()), /dernière/);
  assert.equal(g.autoFlip(t.room, now), false);
});

test('prêt : on n’attend que les joueurs connectés', () => {
  const t = started(3, 3);
  online(t.room);
  g.flip(t.room, t.host, 0, tick());
  const [a, b, c] = t.room.players;
  g.setReady(t.room, a.id, 1, true, tick());
  g.setReady(t.room, b.id, 1, true, now);
  assert.equal(g.autoFlip(t.room, now), false);
  c.online = false;                                                               // le dernier se déconnecte
  assert.equal(g.autoFlip(t.room, tick(10)), true);
  assert.equal(t.room.flipped, 2);
  [a, b].forEach(p => { p.online = false; });
  g.flip(t.room, t.host, 2, tick());
  assert.equal(g.autoFlip(t.room, now), false);                                   // personne en ligne : rien
});

test('prêt : un départ ou une exclusion peut déclencher la suite', () => {
  const t = started(3, 3);
  online(t.room);
  g.flip(t.room, t.host, 0, tick());
  g.setReady(t.room, t.ids[0], 1, true, tick());
  g.setReady(t.room, t.ids[1], 1, true, now);
  g.kick(t.room, t.host, t.ids[2]);
  assert.equal(g.autoFlip(t.room, now), true);
  assert.equal(t.room.flipped, 2);
});

test('montrer des cartes annule les « prêt » et ne bloque pas la suite', () => {
  const t = started(2, 3);
  online(t.room);
  g.flip(t.room, t.host, 0, tick());
  g.setReady(t.room, t.ids[0], 1, true, tick());
  g.reveal(t.room, t.ids[1], [0], now);
  assert.ok(t.room.players.every(p => !p.ready));
  g.setReady(t.room, t.ids[0], 1, true, now);
  g.setReady(t.room, t.ids[1], 1, true, now);
  assert.equal(g.autoFlip(t.room, now + 100), true);                              // sans attendre l'affichage
  assert.equal(t.room.reveals.length, 0);
});

test('les cartes montrées se recachent seules, et on peut les remontrer ensuite', () => {
  const t = started(2, 3);
  g.flip(t.room, t.host, 0, tick());
  const p = t.room.players[1];
  const at = tick();
  g.reveal(t.room, p.id, [1], at);
  const v1 = g.view(t.room, t.host, at + 1000).reveals[0];
  assert.equal(v1.remainingMs, L.revealMs - 1000);
  assert.equal(v1.totalMs, L.revealMs);
  assert.equal(g.view(t.room, t.host, at + L.revealMs - 1).reveals.length, 1);
  assert.equal(g.view(t.room, t.host, at + L.revealMs).reveals.length, 0);        // même sans purge
  assert.equal(g.expireReveals(t.room, at + L.revealMs), true);
  assert.equal(t.room.reveals.length, 0);
  assert.equal(g.expireReveals(t.room, at + L.revealMs), false);
  g.reveal(t.room, p.id, [1], at + L.revealMs);                                  // la même carte, de nouveau
  assert.equal(t.room.reveals.length, 1);
  assert.match(t.room.events.at(-1).text, /montre la carte 2$/);
  // Une carte montrée expirée n'empêche pas la suivante d'être montrée avec les autres
  const later2 = at + L.revealMs + 500;
  g.reveal(t.room, p.id, [3], later2);
  assert.deepEqual(t.room.reveals[0].slots, [1, 3]);
  assert.equal(g.view(t.room, t.host, later2).reveals[0].remainingMs, L.revealMs);
});

const dealt = room => [...room.players.flatMap(p => p.hand), ...room.pyramid.flat()];
const counts = cards => cards.reduce((m, c) => m.set(c, (m.get(c) || 0) + 1), new Map());

test('plusieurs paquets : donne complète, jamais plus d’exemplaires que de paquets', () => {
  for (let decks = 1; decks <= L.maxDecks; decks++) {
    let highest = 0;
    for (let i = 0; i < 200; i++) {
      const t = table(8);
      g.setOptions(t.room, t.host, { decks });
      g.setOptions(t.room, t.host, { floors: g.maxFloorsFor(8, decks) });
      g.start(t.room, t.host);
      const cards = dealt(t.room);
      const floors = decks === 1 ? 5 : 8;
      assert.equal(cards.length, 32 + floors * (floors + 1) / 2);
      highest = Math.max(highest, ...counts(cards).values());
    }
    assert.equal(highest, decks);      // atteint, mais jamais dépassé
  }
});

test('mélange : chaque carte a la même chance de sortir', () => {
  for (const decks of [1, 3]) {
    const seen = new Map(g.DECK.map(c => [c, 0]));
    const rounds = 6000;
    const t = table(2);
    g.setOptions(t.room, t.host, { decks, floors: 2 });
    for (let i = 0; i < rounds; i++) {
      g.start(t.room, t.host);
      for (const c of dealt(t.room)) seen.set(c, seen.get(c) + 1);
      g.backToLobby(t.room, t.host);
    }
    const expected = rounds * 11 / 52;
    const chi2 = [...seen.values()].reduce((sum, n) => sum + (n - expected) ** 2 / expected, 0);
    assert.ok(chi2 < 120, `khi-deux ${chi2.toFixed(1)}`);      // 51 degrés de liberté
  }
});

test('ranger une main qui contient deux fois la même carte', () => {
  const t = started(2, 2);
  const [, p] = t.room.players;
  const [x, y, z] = g.DECK;
  p.hand = [x, x, y, z];
  g.arrange(t.room, p.id, [x, y, x, z]);
  assert.deepEqual(p.hand, [x, y, x, z]);
  for (const bad of [[x, y, y, z], [x, x, x, z], [x, y, z], [x, y, x, z, z], [x, y, x, null], [x, y, x, [z]], [`${x},${y}`, x, z]]) {
    refuses(() => g.arrange(t.room, p.id, bad), /impossible/);
  }
  assert.deepEqual(p.hand, [x, y, x, z]);
});

test('réglage des paquets : limites, hôte, et étages ramenés au possible', () => {
  const t = table(8);
  refuses(() => g.setOptions(t.room, t.ids[1], { decks: 2 }), /hôte/);
  for (const decks of [0, 5, 1.5, '2', null, NaN]) refuses(() => g.setOptions(t.room, t.host, { decks }));
  refuses(() => g.setOptions(t.room, t.host, { floors: 8 }));
  g.setOptions(t.room, t.host, { decks: 2 });
  g.setOptions(t.room, t.host, { floors: 8 });
  assert.equal(g.view(t.room, t.host, now).options.floors, 8);
  g.setOptions(t.room, t.host, { decks: 1 });                       // moins de cartes : la pyramide rétrécit
  const o = g.view(t.room, t.host, now).options;
  assert.deepEqual([o.floors, o.maxFloors, o.decks], [5, 5, 1]);
  refuses(() => g.setOptions(t.room, t.host, { decks: 3, recitation: 'non' }));
  assert.equal(t.room.decks, 1);                                    // réglage refusé : rien n'a changé
  g.setOptions(t.room, t.host, { decks: 3 });
  g.start(t.room, t.host);
  refuses(() => g.setOptions(t.room, t.host, { decks: 1 }), /moment/);
  g.backToLobby(t.room, t.host);
  assert.equal(t.room.decks, 3);                                    // gardé pour la partie suivante
});

test('avatars : animal unique, préférence respectée, valeurs invalides ignorées', () => {
  const { room, player } = g.createRoom('AVAT', 'Ana', tick(), { animal: 3, color: 5 });
  assert.deepEqual(player.avatar, { animal: 3, color: 5 });
  const bob = g.join(room, 'Bob', now, { animal: 3, color: 5 });                // déjà pris : un autre animal
  assert.notEqual(bob.avatar.animal, 3);
  assert.equal(bob.avatar.color, 5);
  for (const [i, bad] of [null, 'x', { animal: -1, color: 99 }, { animal: '2' }, [], { animal: 1.5, color: null }].entries()) {
    const p = g.join(room, `P${i}`, now, bad);
    assert.ok(Number.isInteger(p.avatar.animal) && p.avatar.animal >= 0 && p.avatar.animal < g.ANIMALS.length);
    assert.ok(Number.isInteger(p.avatar.color) && p.avatar.color >= 0 && p.avatar.color < L.colors);
  }
  assert.equal(new Set(room.players.map(p => p.avatar.animal)).size, 8);
  const taken = room.players[2].avatar.animal;
  refuses(() => g.setAvatar(room, player.id, { animal: taken }), /déjà pris/);
  refuses(() => g.setAvatar(room, player.id, { animal: 16 }), /inconnu/);
  refuses(() => g.setAvatar(room, player.id, { color: '1' }), /inconnu/);
  assert.deepEqual(player.avatar, { animal: 3, color: 5 });
  g.setAvatar(room, player.id, { color: 1 });
  g.setAvatar(room, player.id, { animal: 3 });                                  // le sien : permis
  assert.deepEqual(g.view(room, bob.id, now).players[0].avatar, { animal: 3, color: 1 });
});

test('avatars : il y a une couleur par teinte dans la feuille de style', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  for (let i = 0; i < L.colors; i++) assert.ok(css.includes(`.teint-${i} `), `teint-${i}`);
  assert.equal(new Set(g.ANIMALS).size, g.ANIMALS.length);
  assert.ok(g.ANIMALS.length >= 2 * L.maxPlayers);
});

test('réactions : relayées sans changer la partie, et limitées', () => {
  const t = started(2);
  const before = JSON.stringify(g.view(t.room, t.ids[1], now));
  assert.deepEqual(g.react(t.room, t.host, 2, tick()), { playerId: t.host, reaction: 2 });
  refuses(() => g.react(t.room, t.host, 2, now + 100), /Doucement/);
  g.react(t.room, t.ids[1], 0, now + 100);                                      // chacun sa limite
  for (const bad of [-1, g.REACTIONS.length, '0', null, undefined, 0.5]) refuses(() => g.react(t.room, t.host, bad, now + 5000), /inconnue/);
  assert.equal(JSON.stringify(g.view(t.room, t.ids[1], now - 60_000)), before);
  const from = tick();
  let sent = 0;
  for (let i = 0; i < 30; i++) try { g.react(t.room, t.host, 1, from + i * 300); sent++; } catch { /* limité */ }
  assert.equal(sent, L.reactionBurst);
  g.react(t.room, t.host, 1, from + L.reactionWindowMs + 1);
});
