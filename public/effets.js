'use strict';
// Effets visuels. Rien ici ne décide du jeu : sans ce qui suit, tout reste jouable.
//
// L'écran est redessiné en entier à chaque changement. Chaque animation est donc
// repérée par l'heure de son événement et reprend où elle en était. L'état normal
// d'un élément est toujours son état final : si l'utilisateur a demandé moins
// d'animations, il suffit de ne pas les lancer.

const FLIP_MS = 520;
const FLIGHT = { lift: 280, face: 760, back: 1300, end: 1620 };
const SUSPENSE_MS = 600;       // attente avant la première carte montrée
const SHOW_STEP_MS = 420;      // puis entre deux cartes

const calmQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const isCalm = () => calmQuery.matches;

/** Ajoute l'animation CSS `name`, commencée (ou à commencer) à l'heure `at`. */
function play(el, name, at, ms) {
  const elapsed = Date.now() - (at || 0);
  if (isCalm() || elapsed >= ms) return el;
  el.classList.add(name);
  el.style.setProperty('animation-delay', `${-elapsed}ms`);
  return el;
}

/* ---------- Retournement d'une carte ---------- */

const faces = new Map();       // emplacement -> { card, prev, at }

function forgetFaces(prefix = '') {
  for (const key of faces.keys()) if (key.startsWith(prefix)) faces.delete(key);
}

/**
 * Carte qui se retourne quand elle passe de cachée à visible, ou l'inverse.
 * `key` désigne l'emplacement. `first` : heure du retournement pour une carte
 * visible dès sa première apparition ; sans lui, elle s'affiche directement.
 */
function flipCard(key, card, { extra = '', delay = 0, first = 0 } = {}) {
  let face = faces.get(key);
  if (!face) {
    face = first && card ? { card, prev: null, at: first } : { card, prev: card, at: 0 };
    faces.set(key, face);
  } else if (face.card !== card) {
    const turned = !face.card !== !card;
    face = { card, prev: turned ? face.card : card, at: turned ? Date.now() + delay : 0 };
    faces.set(key, face);
  }
  const elapsed = Date.now() - face.at;
  if (isCalm() || elapsed >= FLIP_MS || face.prev === face.card) return cardEl(card, extra);

  const el = cardEl(card, `${extra} retourne`);
  const front = el.firstChild;
  const back = cardEl(face.prev).firstChild;
  back.alt = '';
  back.className = 'verso';
  const pivot = h('span', { class: 'pivot' }, front, back);
  pivot.style.setProperty('animation-delay', `${-elapsed}ms`);
  pivot.addEventListener('animationend', event => {
    if (event.target === pivot && el.isConnected) {
      el.classList.remove('retourne');
      el.replaceChildren(front);
    }
  });
  el.append(pivot);
  return el;
}

/* ---------- Enseignes (cœur, carreau, trèfle, pique) ---------- */

const SUIT_PATHS = [
  'M12 21C5 15 2 11.500 2 8a5 5 0 0 1 10-1.500A5 5 0 0 1 22 8c0 3.500-3 7-10 13z',
  'M12 1 20 12 12 23 4 12z',
  'M12 2a4.600 4.600 0 0 1 4.200 6.500 4.700 4.700 0 1 1-2.800 8c.2 2.200.9 4 2.100 5.500h-7c1.200-1.500 1.900-3.300 2.100-5.500a4.700 4.700 0 1 1-2.800-8A4.600 4.600 0 0 1 12 2z',
  'M12 2c6 5.500 10 8.500 10 12.500a4.700 4.700 0 0 1-8.600 2.700c.2 2 .9 3.600 2.100 4.800h-7c1.200-1.200 1.900-2.800 2.100-4.800A4.700 4.700 0 0 1 2 14.500C2 10.500 6 7.500 12 2z',
];

function suitEl(index, className) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', className);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', SUIT_PATHS[index % 4]);
  svg.append(path);
  return svg;
}

/* ---------- Couche au-dessus de la table : elle survit aux redessins ---------- */

const $fx = document.getElementById('fx');

function clearFx() { $fx.replaceChildren(); }


/** Rayons tournants, à placer derrière des cartes. */
function raysEl(kind) {
  const wheel = h('span', { class: 'roue' });
  wheel.style.setProperty('animation-delay', `${-(Date.now() % 18_000)}ms`);
  return h('span', { class: `rayons ${kind}`, 'aria-hidden': 'true' }, wheel);
}

/**
 * La carte quitte la pyramide, se retourne en grand au milieu de la table,
 * puis reprend sa place.
 */
function flyCard(slot, scene, card, caption) {
  clearFx();
  if (!slot || !scene) return;
  const from = slot.getBoundingClientRect();
  const area = scene.getBoundingClientRect();
  if (!from.width || !area.width) return;
  const width = Math.min(area.width * 0.42, (area.height * 0.62) / 1.4, 190);
  const height = width * 1.4;
  const left = area.left + (area.width - width) / 2;
  const top = area.top + (area.height - height) / 2 - 10;

  const front = cardEl(card).firstChild;
  const back = cardEl(null).firstChild;
  front.alt = back.alt = '';
  back.className = 'verso';
  const pivot = h('span', { class: 'pivot fixe' }, front, back);
  const flying = h('span', { class: 'carte volante' }, pivot);
  flying.style.setProperty('--l', `${width}px`);
  const rays = raysEl('or');
  const label = h('strong', { class: 'legende' }, caption);
  const box = h('div', { class: 'vol' }, rays, flying, label);
  for (const [name, value] of [['left', left], ['top', top], ['width', width], ['height', height]]) {
    box.style.setProperty(name, `${value}px`);
  }
  $fx.append(box);

  const at = ms => ms / FLIGHT.end;
  const timing = { duration: FLIGHT.end, fill: 'both' };
  const home = `translate(${from.left + from.width / 2 - left - width / 2}px, ${from.top + from.height / 2 - top - height / 2}px) scale(${from.width / width})`;
  const ease = 'cubic-bezier(.3, 1.3, .5, 1)';
  flying.animate([
    { transform: home, offset: 0, easing: 'ease-out' },
    { transform: 'none', offset: at(FLIGHT.lift) },
    { transform: 'none', offset: at(FLIGHT.back), easing: 'ease-in' },
    { transform: home, offset: 1 },
  ], timing);
  pivot.animate([
    { transform: 'perspective(900px) rotateY(-180deg)', offset: 0 },
    { transform: 'perspective(900px) rotateY(-180deg)', offset: at(FLIGHT.lift), easing: ease },
    { transform: 'perspective(900px) rotateY(0deg)', offset: at(FLIGHT.face) },
    { transform: 'perspective(900px) rotateY(0deg)', offset: 1 },
  ], timing);
  rays.animate([
    { opacity: 0, transform: 'scale(.4)', offset: 0 },
    { opacity: 0, transform: 'scale(.4)', offset: at(FLIGHT.lift + 120) },
    { opacity: 1, transform: 'scale(1)', offset: at(FLIGHT.face) },
    { opacity: 1, transform: 'scale(1.05)', offset: at(FLIGHT.back - 100) },
    { opacity: 0, transform: 'scale(.8)', offset: 1 },
  ], timing);
  label.animate([
    { opacity: 0, transform: 'translateY(8px)', offset: 0 },
    { opacity: 0, transform: 'translateY(8px)', offset: at(FLIGHT.face - 160) },
    { opacity: 1, transform: 'none', offset: at(FLIGHT.face) },
    { opacity: 1, transform: 'none', offset: at(FLIGHT.back - 60) },
    { opacity: 0, transform: 'none', offset: at(FLIGHT.back + 60) },
    { opacity: 0, offset: 1 },
  ], timing).finished.then(() => box.remove(), () => {});
}

/* ---------- Réactions en direct ---------- */

const $reactions = document.getElementById('reactions');

/** Un emoji s'élève depuis l'avatar du joueur, avec son prénom, au-dessus de tout. */
function showReaction(playerId, reaction) {
  const player = S.players.find(p => p.id === playerId);
  const emoji = S.choices.reactions[reaction];
  if (!player || !emoji || document.hidden) return;
  while ($reactions.children.length >= 24) $reactions.firstChild.remove();

  const seats = [...$app.querySelectorAll('[data-avatar]')].filter(el => el.dataset.avatar === playerId);
  const seat = seats.map(el => el.getBoundingClientRect())
    .find(r => r.width && r.top > 60 && r.bottom < window.innerHeight);
  const { innerWidth: width, innerHeight: height } = window;
  const x = Math.min(width - 44, Math.max(44, seat ? seat.left + seat.width / 2 : width / 2));
  // Assez bas pour que l'emoji ait la place de monter sans sortir de l'écran.
  const y = Math.max(seat ? seat.top : height * 0.7, Math.min(height * 0.6, 210));
  const rise = Math.max(90, Math.min(y - 70, height * 0.42));

  const el = h('div', { class: 'envol' }, h('span', { class: 'emoji' }, emoji), h('span', { class: 'qui' }, player.name));
  el.style.setProperty('left', `${x}px`);
  el.style.setProperty('top', `${y}px`);
  $reactions.append(el);
  const sway = (Math.random() - 0.5) * 60;
  const frames = isCalm()
    ? [{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }]
    : [
      { transform: 'translate(0, 10px) scale(.2)', opacity: 0 },
      { transform: 'translate(0, -26px) scale(1.35)', opacity: 1, offset: 0.12 },
      { transform: 'translate(0, -34px) scale(1)', opacity: 1, offset: 0.24 },
      { transform: `translate(${sway}px, ${-rise * 0.75}px) scale(1)`, opacity: 1, offset: 0.75 },
      { transform: `translate(${sway / 2}px, ${-rise}px) scale(.9)`, opacity: 0 },
    ];
  el.animate(frames, { duration: isCalm() ? 1600 : 2400, easing: 'ease-out', fill: 'both' })
    .finished.then(() => el.remove(), () => {});
}

/** Pluie d'enseignes sur tout l'écran, pour la fin de partie. */
function suitRain(count = 44) {
  if (isCalm()) return;
  clearFx();
  const height = window.innerHeight + 60;
  for (let i = 0; i < count; i++) {
    const suit = suitEl(i, `pluie teinte-${i % 3}`);
    const size = 12 + Math.random() * 18;
    suit.style.setProperty('left', `${Math.random() * 100}%`);
    suit.style.setProperty('width', `${size}px`);
    $fx.append(suit);
    const drift = (Math.random() - 0.5) * 140;
    const spin = (Math.random() - 0.5) * 900;
    suit.animate([
      { transform: 'translate(0, -40px) rotate(0deg)', opacity: 1 },
      { opacity: 1, offset: 0.8 },
      { transform: `translate(${drift}px, ${height}px) rotate(${spin}deg)`, opacity: 0 },
    ], {
      duration: 2200 + Math.random() * 1800, delay: Math.random() * 900, fill: 'both',
      easing: 'cubic-bezier(.3, .2, .7, 1)',
    }).finished.then(() => suit.remove(), () => {});
  }
}

/* ---------- Cartes montrées après un « bluff » ---------- */

const shows = new Map();       // joueur -> { cards: emplacement -> heure, verdictAt }

/** Fixe l'heure de chaque retournement à partir des cartes montrées par le serveur. */
function planShows(reveals, now) {
  const fresh = [];
  for (const id of shows.keys()) {
    if (!reveals.some(r => r.playerId === id)) {
      shows.delete(id);
      forgetFaces(`montre:${id}:`);
    }
  }
  for (const r of reveals) {
    let show = shows.get(r.playerId);
    const known = Boolean(show);
    if (!known) shows.set(r.playerId, (show = { cards: new Map(), verdictAt: 0 }));
    const added = r.cards.filter(c => !show.cards.has(c.slot));
    if (!added.length) continue;
    // L'âge donné par le serveur garde tous les téléphones au même rythme.
    const start = (known ? now : now - (r.totalMs - r.remainingMs)) + SUSPENSE_MS;
    added.forEach((c, i) => show.cards.set(c.slot, start + i * SHOW_STEP_MS));
    show.verdictAt = start + (added.length - 1) * SHOW_STEP_MS + FLIP_MS + 60;
    fresh.push(r);
  }
  return fresh;
}

const rankOf = card => card.split('/')[1].split('_')[1];

/** Compare les cartes montrées à la carte de la pyramide, comme on le ferait à l'œil. */
function judge(reveal, current) {
  const good = reveal.cards.filter(c => rankOf(c.card) === rankOf(current.card)).length;
  const n = reveal.cards.length;
  if (good === n) return { kind: 'bonne', text: n === 1 ? 'C’est la bonne !' : `Les ${n} sont bonnes !` };
  if (good === 0) return { kind: 'ratee', text: 'Raté !' };
  return { kind: 'mitigee', text: `${good} bonne${good > 1 ? 's' : ''} sur ${n}` };
}

/** Les cartes d'un joueur sur leur estrade, avec les effets derrière. */
function stageEl(reveal, current) {
  const show = shows.get(reveal.playerId);
  const verdict = judge(reveal, current);
  const at = show.verdictAt;
  const stage = h('div', { class: `estrade ${verdict.kind}` },
    raysEl('attente'),
    play(raysEl(verdict.kind), 'apparait', at, 400));
  if (verdict.kind === 'bonne' && !isCalm() && Date.now() < at + 1500) {
    for (let i = 0; i < 18; i++) {
      const angle = (i / 18) * 2 * Math.PI + (i % 2) * 0.17;
      const reach = 95 + (i * 37) % 70;
      const suit = suitEl(i, `eclat teinte-${i % 3}`);
      suit.style.setProperty('--x', `${Math.round(Math.cos(angle) * reach * 1.25)}px`);
      suit.style.setProperty('--y', `${Math.round(Math.sin(angle) * reach)}px`);
      suit.style.setProperty('--r', `${(i * 83) % 360}deg`);
      stage.append(play(suit, 'jaillit', at + (i % 3) * 60, 1200));
    }
  }
  stage.append(
    h('div', { class: 'cartes-main' }, reveal.cards.map(c => {
      const flipAt = show.cards.get(c.slot);
      const good = rankOf(c.card) === rankOf(current.card);
      const card = flipCard(`montre:${reveal.playerId}:${c.slot}`, c.card,
        { extra: good ? 'juste' : 'fausse', first: flipAt });
      const place = h('div', { class: 'emplacement' },
        play(card, good ? 'triomphe' : 'secoue', at, 600),
        h('span', { class: 'numero' }, `carte ${c.slot + 1}`));
      return play(place, 'tremble', flipAt - 420, 420);
    })),
    play(h('p', { class: 'verdict', role: 'status' }, verdict.text), 'tamponne', at, 420));
  return stage;
}
