'use strict';
// Règles du jeu. Aucune dépendance au réseau : tout est testable à part.
// Le serveur est le seul à connaître les cartes ; chaque joueur ne reçoit
// que ce qu'il a le droit de voir (voir la fonction view).

const crypto = require('node:crypto');

const LIMITS = Object.freeze({
  minPlayers: 2,
  maxPlayers: 8,
  minFloors: 2,
  maxFloors: 8,
  defaultFloors: 5,
  maxDecks: 4,             // paquets de 52 cartes mélangés ensemble
  handSize: 4,
  nameLength: 16,
  peekMs: 10_000,          // durée d'affichage d'une carte regardée
  revealHoldMs: 4_000,     // une carte montrée reste visible au moins ce temps
  revealMs: 10_000,        // puis elle se recache toute seule (pour tout le monde en même temps)
  flipGapMs: 1_000,        // évite de retourner deux cartes d'un double appui
  reclaimAfterMs: 5_000,   // reprise d'un joueur déconnecté depuis un autre appareil
  claimHostAfterMs: 20_000,
  events: 40,
  colors: 8,               // teintes d'avatar définies dans style.css
  reactionGapMs: 250,      // anti-spam : au plus une réaction toutes les 250 ms…
  reactionBurst: 12,       // … et 12 par période de 10 secondes
  reactionWindowMs: 10_000,
});

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const SUITS = [
  ['coeurs', 'coeur'],
  ['carreaux', 'carreau'],
  ['trefles', 'trefle'],
  ['piques', 'pique'],
];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

/** Identifiants de cartes : ils correspondent au chemin de l'image. */
const DECK = Object.freeze(SUITS.flatMap(([folder, suit]) =>
  RANKS.map((rank, i) => `${folder}/${String(i + 1).padStart(2, '0')}_${rank}_${suit}`)));

// Rangement par défaut : du 2 à l'As ; à valeur égale, trèfle, carreau, cœur, pique.
const RANK_ORDER = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUIT_ORDER = ['trefle', 'carreau', 'coeur', 'pique'];

function cardStrength(card) {
  const [, rank, suit] = card.split('/')[1].split('_');
  return RANK_ORDER.indexOf(rank) * SUIT_ORDER.length + SUIT_ORDER.indexOf(suit);
}

const sortCards = cards => cards.slice().sort((a, b) => cardStrength(a) - cardStrength(b));

/** Deux fois plus d'animaux que de joueurs : chacun a toujours le choix. */
const ANIMALS = Object.freeze(['🦊', '🐼', '🐸', '🐵', '🦁', '🐯', '🐨', '🐷', '🐙', '🦄', '🐺', '🐔', '🐧', '🦉', '🐢', '🦈']);
const REACTIONS = Object.freeze(['😂', '😱', '🤥', '👏', '🔥', '🍻', '😭']);

class GameError extends Error {
  constructor(message, code = 'refus') {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

function check(condition, message, code) {
  if (!condition) throw new GameError(message, code);
}

function shuffle(cards) {
  const a = cards.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pyramidSize = floors => (floors * (floors + 1)) / 2;

/** Plus grande pyramide possible une fois les mains distribuées. */
function maxFloorsFor(playerCount, decks) {
  const available = DECK.length * decks - LIMITS.handSize * playerCount;
  let floors = LIMITS.maxFloors;
  while (floors > LIMITS.minFloors && pyramidSize(floors) > available) floors--;
  return floors;
}

function cleanName(raw) {
  check(typeof raw === 'string', 'Écris ton prénom.', 'nom');
  const name = raw
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  check(name.length > 0, 'Écris ton prénom.', 'nom');
  check([...name].length <= LIMITS.nameLength,
    `Ton prénom doit faire ${LIMITS.nameLength} caractères au maximum.`, 'nom');
  return name;
}

const nameKey = name => name.toLocaleLowerCase('fr');

function randomCode(length = 4) {
  let code = '';
  for (let i = 0; i < length; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return code;
}

const isIndex = (value, length) => Number.isInteger(value) && value >= 0 && value < length;

/** Avatar souhaité s'il est libre ; sinon un animal et une couleur que personne n'a. */
function pickAvatar(players, wanted) {
  const free = (length, key) => {
    const all = Array.from({ length }, (_, i) => i);
    const unused = all.filter(i => !players.some(p => p.avatar[key] === i));
    const from = unused.length ? unused : all;
    return from[crypto.randomInt(from.length)];
  };
  const wish = wanted && typeof wanted === 'object' ? wanted : {};
  const available = isIndex(wish.animal, ANIMALS.length) &&
    !players.some(p => p.avatar.animal === wish.animal);
  return {
    animal: available ? wish.animal : free(ANIMALS.length, 'animal'),
    color: isIndex(wish.color, LIMITS.colors) ? wish.color : free(LIMITS.colors, 'color'),
  };
}

function newPlayer(name, now, avatar) {
  return {
    avatar,
    reactedAt: [],       // heures des dernières réactions
    id: crypto.randomBytes(6).toString('hex'),
    token: crypto.randomBytes(18).toString('base64url'),
    name,
    online: false,
    offlineSince: now,
    hand: [],
    memorized: false,
    ready: false,        // prêt pour la carte suivante
    peek: null,          // { slots, until }
    shown: new Set(),    // emplacements retournés pendant la récitation
  };
}

function addEvent(room, kind, text, playerId = null) {
  room.events.push({ id: ++room.eventSeq, kind, text, playerId });
  if (room.events.length > LIMITS.events) room.events.shift();
}

function createRoom(code, rawName, now, avatar) {
  const host = newPlayer(cleanName(rawName), now, pickAvatar([], avatar));
  const room = {
    code,
    phase: 'salon',
    hostId: host.id,
    players: [host],
    floors: LIMITS.defaultFloors,
    decks: 1,
    recitation: true,
    pyramid: [],         // pyramid[0] = étage 1 (le bas)
    flipped: 0,
    lastFlipAt: 0,
    reveals: [],         // { id, playerId, slots, at }
    revealSeq: 0,
    events: [],
    eventSeq: 0,
    version: 1,
    round: 0,
    touchedAt: now,
  };
  return { room, player: host };
}

const findPlayer = (room, id) => room.players.find(p => p.id === id);
const findByToken = (room, token) =>
  typeof token === 'string' ? room.players.find(p => p.token === token) : undefined;

function requirePlayer(room, id) {
  const player = findPlayer(room, id);
  check(player, 'Tu ne fais plus partie de cette partie.', 'session');
  return player;
}

function requireHost(room, id) {
  requirePlayer(room, id);
  check(room.hostId === id, 'Seul l’hôte peut faire ça.');
}

function requirePhase(room, ...phases) {
  check(phases.includes(room.phase), 'Ce n’est pas possible à ce moment de la partie.');
}

/** Rejoindre une partie, ou reprendre la place d'un joueur déconnecté. */
function join(room, rawName, now, avatar) {
  const name = cleanName(rawName);
  const existing = room.players.find(p => nameKey(p.name) === nameKey(name));
  if (existing) {
    const away = !existing.online && now - existing.offlineSince >= LIMITS.reclaimAfterMs;
    check(away, 'Ce prénom est déjà pris dans cette partie. Si c’est toi, réessaie dans quelques secondes.', 'nom');
    existing.token = crypto.randomBytes(18).toString('base64url');
    existing.offlineSince = now;
    addEvent(room, 'arrivee', `${existing.name} revient depuis un autre appareil ou navigateur`, existing.id);
    return existing;
  }
  check(room.phase === 'salon',
    'La partie a déjà commencé. Attends que l’hôte revienne au salon.', 'commencee');
  check(room.players.length < LIMITS.maxPlayers,
    `La partie est complète (${LIMITS.maxPlayers} joueurs).`, 'complete');
  const player = newPlayer(name, now, pickAvatar(room.players, avatar));
  room.players.push(player);
  addEvent(room, 'arrivee', `${player.name} a rejoint la partie`, player.id);
  return player;
}

/** Changer d'avatar, à tout moment. Un animal n'appartient qu'à un seul joueur. */
function setAvatar(room, playerId, wanted) {
  const player = requirePlayer(room, playerId);
  const { animal = player.avatar.animal, color = player.avatar.color } = wanted;
  check(isIndex(animal, ANIMALS.length) && isIndex(color, LIMITS.colors), 'Avatar inconnu.');
  check(!room.players.some(p => p !== player && p.avatar.animal === animal),
    'Cet animal est déjà pris.');
  player.avatar = { animal, color };
}

/** Réaction en direct : elle ne change pas la partie, elle est seulement relayée. */
function react(room, playerId, reaction, now) {
  const player = requirePlayer(room, playerId);
  check(isIndex(reaction, REACTIONS.length), 'Réaction inconnue.');
  const recent = player.reactedAt.filter(at => now - at < LIMITS.reactionWindowMs);
  check(recent.length < LIMITS.reactionBurst &&
    (!recent.length || now - recent[recent.length - 1] >= LIMITS.reactionGapMs),
    'Doucement sur les réactions !', 'perime');
  player.reactedAt = [...recent, now];
  return { playerId, reaction };
}

function nextHost(room) {
  return room.players.find(p => p.online) || room.players[0];
}

function removePlayer(room, player) {
  room.players = room.players.filter(p => p !== player);
  room.reveals = room.reveals.filter(r => r.playerId !== player.id);
  if (room.hostId === player.id && room.players.length) {
    const host = nextHost(room);
    room.hostId = host.id;
    addEvent(room, 'hote', `${host.name} devient l’hôte`, host.id);
  }
}

function leave(room, playerId) {
  const player = requirePlayer(room, playerId);
  addEvent(room, 'depart', `${player.name} a quitté la partie`, player.id);
  removePlayer(room, player);
}

function kick(room, hostId, targetId) {
  requireHost(room, hostId);
  check(hostId !== targetId, 'Pour partir, utilise « Quitter la partie ».');
  const target = findPlayer(room, targetId);
  check(target, 'Ce joueur est déjà parti.');
  addEvent(room, 'depart', `${target.name} a été retiré par l’hôte`, target.id);
  removePlayer(room, target);
}

function canClaimHost(room, playerId, now) {
  const host = findPlayer(room, room.hostId);
  return room.hostId !== playerId &&
    (!host || (!host.online && now - host.offlineSince >= LIMITS.claimHostAfterMs));
}

function claimHost(room, playerId, now) {
  const player = requirePlayer(room, playerId);
  check(canClaimHost(room, playerId, now), 'L’hôte est toujours là.');
  room.hostId = player.id;
  addEvent(room, 'hote', `${player.name} devient l’hôte`, player.id);
}

function setOptions(room, hostId, { floors = room.floors, decks = room.decks, recitation = room.recitation }) {
  requireHost(room, hostId);
  requirePhase(room, 'salon');
  // Tout est vérifié avant d'être appliqué : un réglage refusé ne change rien.
  check(Number.isInteger(decks) && decks >= 1 && decks <= LIMITS.maxDecks,
    `Choisis entre 1 et ${LIMITS.maxDecks} paquets.`);
  if (floors !== room.floors) {
    const max = maxFloorsFor(room.players.length, decks);
    check(Number.isInteger(floors) && floors >= LIMITS.minFloors && floors <= max,
      `Choisis entre ${LIMITS.minFloors} et ${max} étages.`);
  }
  check(typeof recitation === 'boolean', 'Réglage invalide.');
  Object.assign(room, { floors, decks, recitation });
}

/** Le choix de l'hôte, ramené à ce que permettent les joueurs et les paquets présents. */
const effectiveFloors = room =>
  Math.min(room.floors, maxFloorsFor(room.players.length, room.decks));

function resetRound(room) {
  room.pyramid = [];
  room.flipped = 0;
  room.lastFlipAt = 0;
  room.reveals = [];
  for (const p of room.players) {
    p.hand = [];
    p.memorized = false;
    p.ready = false;
    p.peek = null;
    p.shown = new Set();
  }
}

function start(room, hostId) {
  requireHost(room, hostId);
  requirePhase(room, 'salon');
  check(room.players.length >= LIMITS.minPlayers,
    `Il faut au moins ${LIMITS.minPlayers} joueurs.`);
  const floors = effectiveFloors(room);
  resetRound(room);
  room.floors = floors;
  const deck = shuffle(Array.from({ length: room.decks }, () => DECK).flat());
  for (const p of room.players) p.hand = sortCards(deck.splice(0, LIMITS.handSize));
  for (let width = floors; width >= 1; width--) room.pyramid.push(deck.splice(0, width));
  room.phase = 'memo';
  room.round++;
  addEvent(room, 'phase', room.decks > 1
    ? `Les cartes sont distribuées (${room.decks} paquets mélangés)`
    : 'Les cartes sont distribuées');
}

function memorized(room, playerId) {
  const player = requirePlayer(room, playerId);
  // Un second appui, ou un appui arrivé après la première carte, est sans effet.
  if (room.phase === 'jeu') return;
  requirePhase(room, 'memo');
  player.memorized = true;
}

/**
 * Ranger sa main, tant qu'on la mémorise. On reçoit l'ordre complet voulu :
 * une demande envoyée deux fois donne le même résultat.
 */
function arrange(room, playerId, order) {
  const player = requirePlayer(room, playerId);
  check(room.phase === 'memo' && !player.memorized,
    'Trop tard pour ranger tes cartes : la mémorisation est terminée.');
  // Avec plusieurs paquets, une main peut contenir deux fois la même carte :
  // on compare donc les deux listes triées, doublons compris.
  const owned = player.hand.slice().sort();
  check(Array.isArray(order) && order.length === owned.length &&
    order.slice().sort().every((card, i) => card === owned[i]),
    'Rangement impossible.');
  player.hand = order.slice();
}

const totalCards = room => room.pyramid.reduce((n, row) => n + row.length, 0);

/** Position de la i-ème carte retournée : de bas en haut, de gauche à droite. */
function positionOf(room, index) {
  let rest = index;
  for (let row = 0; row < room.pyramid.length; row++) {
    if (rest < room.pyramid[row].length) return { row, col: rest };
    rest -= room.pyramid[row].length;
  }
  return null;
}

function revealHoldLeft(room, now) {
  return room.reveals.reduce(
    (left, r) => Math.max(left, r.at + LIMITS.revealHoldMs - now), 0);
}

function flipWaitMs(room, now) {
  return Math.max(0, revealHoldLeft(room, now), room.lastFlipAt + LIMITS.flipGapMs - now);
}

function turnOver(room, now) {
  if (room.phase === 'memo') {
    room.phase = 'jeu';
    for (const p of room.players) p.memorized = true;
  }
  room.flipped++;
  room.lastFlipAt = now;
  room.reveals = [];
  for (const p of room.players) p.ready = false;
}

/**
 * `expected` est le nombre de cartes déjà retournées vu par l'hôte :
 * une demande en double ou en retard est ainsi refusée.
 */
function flip(room, hostId, expected, now) {
  requireHost(room, hostId);
  requirePhase(room, 'memo', 'jeu');
  check(expected === room.flipped, 'Cette carte est déjà retournée.', 'perime');
  check(room.flipped < totalCards(room), 'Toute la pyramide est retournée.');
  check(flipWaitMs(room, now) === 0, 'Attends une seconde avant de continuer.', 'attendre');
  turnOver(room, now);
}

/** Joueurs dont il faut attendre l'avis : ceux qui sont connectés. */
const waitedFor = room => room.players.filter(p => p.online);

/**
 * « Prêt » pour la carte suivante. `expected` est le nombre de cartes retournées
 * vu par le joueur : un appui arrivé après le retournement ne compte pas pour
 * la carte d'après. On peut annuler en renvoyant value = false.
 */
function setReady(room, playerId, expected, value, now) {
  const player = requirePlayer(room, playerId);
  requirePhase(room, 'jeu');
  check(typeof value === 'boolean', 'Réglage invalide.');
  check(expected === room.flipped, 'La carte a changé.', 'perime');
  check(room.flipped < totalCards(room), 'C’était la dernière carte.', 'perime');
  check(now - room.lastFlipAt >= LIMITS.flipGapMs, 'Regarde d’abord la carte.', 'perime');
  player.ready = value;
}

/**
 * Retourne la carte suivante dès que tous les joueurs connectés sont prêts,
 * sans attendre la fin de l'affichage d'éventuelles cartes montrées.
 * Renvoie true si une carte a été retournée.
 */
function autoFlip(room, now) {
  if (room.phase !== 'jeu' || room.flipped >= totalCards(room)) return false;
  const waited = waitedFor(room);
  if (!waited.length || !waited.every(p => p.ready)) return false;
  turnOver(room, now);
  return true;
}

function cleanSlots(slots) {
  check(Array.isArray(slots) && slots.length >= 1 && slots.length <= LIMITS.handSize &&
    slots.every(s => Number.isInteger(s) && s >= 0 && s < LIMITS.handSize) &&
    new Set(slots).size === slots.length, 'Choisis au moins une de tes cartes.');
  return slots.slice().sort((a, b) => a - b);
}

function positionsText(slots) {
  const n = slots.map(s => s + 1);
  if (n.length === 1) return `la carte ${n[0]}`;
  return `les cartes ${n.slice(0, -1).join(', ')} et ${n[n.length - 1]}`;
}

const activePeek = (player, now) => (player.peek && player.peek.until > now ? player.peek : null);

/** Revoir ses cartes : autorisé, annoncé à tous, une gorgée par carte. */
function peek(room, playerId, rawSlots, now) {
  const player = requirePlayer(room, playerId);
  requirePhase(room, 'memo', 'jeu');
  check(room.phase === 'jeu' || player.memorized, 'Termine d’abord de mémoriser tes cartes.');
  const slots = cleanSlots(rawSlots);
  check(!activePeek(player, now), 'Cache d’abord les cartes affichées.', 'perime');
  player.peek = { slots, until: now + LIMITS.peekMs };
  const n = slots.length;
  const s = n > 1 ? 's' : '';
  addEvent(room, 'regard',
    `${player.name} a regardé ${n} carte${s} : ${n} gorgée${s}`, player.id);
}

function hidePeek(room, playerId) {
  requirePlayer(room, playerId).peek = null;
}

const isExpired = (r, now) => r.at + LIMITS.revealMs <= now;

/** Les cartes montrées se recachent seules après un moment. Renvoie true si l'état a changé. */
function expireReveals(room, now) {
  const before = room.reveals.length;
  room.reveals = room.reveals.filter(r => !isExpired(r, now));
  return room.reveals.length !== before;
}

/** Montrer à tout le monde, après un « bluff » annoncé à l'oral. */
function reveal(room, playerId, rawSlots, now) {
  const player = requirePlayer(room, playerId);
  requirePhase(room, 'jeu');
  const slots = cleanSlots(rawSlots);
  expireReveals(room, now);
  // Un « bluff » relance la discussion : il faut redire « prêt » ensuite.
  for (const p of room.players) p.ready = false;
  // Les cartes déjà à l'écran y restent : on ajoute, on ne remplace pas.
  let entry = room.reveals.find(r => r.playerId === playerId);
  if (entry) {
    const added = slots.filter(s => !entry.slots.includes(s));
    if (!added.length) return;
    entry.slots = [...entry.slots, ...added].sort((a, b) => a - b);
    entry.at = now;
    entry.id = ++room.revealSeq;
    addEvent(room, 'montre', `${player.name} montre aussi ${positionsText(added)}`, player.id);
  } else {
    entry = { id: ++room.revealSeq, playerId, slots, at: now };
    room.reveals.push(entry);
    addEvent(room, 'montre', `${player.name} montre ${positionsText(slots)}`, player.id);
  }
}

/** Recacher des cartes montrées. Elles restent dans la main, à la même place. */
function hideReveal(room, playerId, targetId, now) {
  requirePlayer(room, playerId);
  expireReveals(room, now);
  check(playerId === targetId || playerId === room.hostId,
    'Seuls ce joueur et l’hôte peuvent recacher ces cartes.');
  const entry = room.reveals.find(r => r.playerId === targetId);
  if (!entry) return;
  check(now - entry.at >= LIMITS.revealHoldMs,
    'Laisse à tout le monde le temps de voir.', 'attendre');
  room.reveals = room.reveals.filter(r => r !== entry);
}

/** Après la dernière carte : récitation si elle est activée, sinon fin. */
function advance(room, hostId, now) {
  requireHost(room, hostId);
  if (room.phase === 'recitation') {
    room.phase = 'fin';
    addEvent(room, 'phase', 'Partie terminée');
    return;
  }
  requirePhase(room, 'jeu');
  check(room.flipped === totalCards(room), 'Il reste des cartes à retourner.');
  check(flipWaitMs(room, now) === 0, 'Attends une seconde avant de continuer.', 'attendre');
  room.reveals = [];
  for (const p of room.players) p.peek = null;
  room.phase = room.recitation ? 'recitation' : 'fin';
  addEvent(room, 'phase', room.recitation ? 'Place à la récitation' : 'Partie terminée');
}

/** Récitation : on annonce à voix haute, puis on retourne la carte. Gratuit. */
function recite(room, playerId, slot) {
  const player = requirePlayer(room, playerId);
  requirePhase(room, 'recitation');
  const [s] = cleanSlots([slot]);
  player.shown.add(s);
}

function backToLobby(room, hostId) {
  requireHost(room, hostId);
  check(room.phase !== 'salon', 'Vous êtes déjà au salon.');
  resetRound(room);
  room.phase = 'salon';
  addEvent(room, 'phase', 'Retour au salon');
}

/** Ce qu'un joueur donné a le droit de recevoir. */
function view(room, playerId, now) {
  const me = requirePlayer(room, playerId);
  const peeking = activePeek(me, now);
  const showAll = room.phase === 'fin';

  let index = 0;
  const pyramid = room.pyramid.map(row => row.map(card => (index++ < room.flipped ? card : null)));
  let current = null;
  if (room.flipped > 0) {
    const { row, col } = positionOf(room, room.flipped - 1);
    current = { card: room.pyramid[row][col], row, col };
  }

  return {
    version: room.version,
    code: room.code,
    phase: room.phase,
    round: room.round,
    hostId: room.hostId,
    you: {
      id: me.id,
      name: me.name,
      memorized: me.memorized,
      ready: me.ready,
      // La main complète n'est envoyée qu'avant « J'ai mémorisé ».
      hand: room.phase === 'memo' && !me.memorized ? me.hand.slice() : null,
      peek: peeking ? {
        cards: peeking.slots.map(slot => ({ slot, card: me.hand[slot] })),
        remainingMs: peeking.until - now,
      } : null,
    },
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      online: p.online,
      memorized: p.memorized,
      ready: p.ready,
      cards: room.phase === 'recitation' || showAll
        ? p.hand.map((card, slot) => (showAll || p.shown.has(slot) ? card : null))
        : null,
    })),
    options: {
      floors: room.phase === 'salon' ? effectiveFloors(room) : room.floors,
      minFloors: LIMITS.minFloors,
      maxFloors: maxFloorsFor(room.players.length, room.decks),
      decks: room.decks,
      maxDecks: LIMITS.maxDecks,
      recitation: room.recitation,
    },
    choices: { animals: ANIMALS, colors: LIMITS.colors, reactions: REACTIONS },
    pyramid,
    flipped: room.flipped,
    total: totalCards(room),
    current,
    reveals: room.reveals.filter(r => !isExpired(r, now)).map(r => {
      const p = findPlayer(room, r.playerId);
      return {
        id: r.id,
        playerId: r.playerId,
        name: p.name,
        cards: r.slots.map(slot => ({ slot, card: p.hand[slot] })),
        holdMs: Math.max(0, r.at + LIMITS.revealHoldMs - now),
        remainingMs: Math.max(0, r.at + LIMITS.revealMs - now),
        totalMs: LIMITS.revealMs,
      };
    }),
    flipWaitMs: flipWaitMs(room, now),
    canClaimHost: canClaimHost(room, playerId, now),
    events: room.events.slice(),
  };
}

module.exports = {
  LIMITS, DECK, ANIMALS, REACTIONS, GameError,
  maxFloorsFor, cleanName, randomCode,
  setAvatar, react,
  createRoom, join, leave, kick, claimHost, canClaimHost,
  setOptions, start, memorized, arrange, flip, setReady, autoFlip, expireReveals, peek, hidePeek,
  reveal, hideReveal, advance, recite, backToLobby,
  view, findPlayer, findByToken,
};
