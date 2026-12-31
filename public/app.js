'use strict';
// Interface du jeu. Le serveur décide de tout ; ce fichier affiche l'état reçu
// et envoie les actions du joueur.

const BACK = 'cartes/dos/dos_carte.png';
const STORE = 'pyramide.session';
const NAME_STORE = 'pyramide.nom';
const AVATAR_STORE = 'pyramide.avatar';

const $app = document.getElementById('app');
const $toasts = document.getElementById('toasts');

/* ---------- Mémoire locale (peut être indisponible en navigation privée) ---------- */

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function save(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* le jeu fonctionne sans */ }
}

/* ---------- État de l'écran ---------- */

const urlCode = (new URLSearchParams(location.search).get('partie') || '')
  .toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);

let session = load(STORE);        // { code, token }
let S = null;                     // dernier état reçu du serveur
const home = { name: load(NAME_STORE) || '', code: urlCode, error: '', at: Date.now() };

const ui = {
  busy: false,
  wanted: {},                     // réglages demandés, pas encore confirmés par le serveur
  stepping: false,
  selected: new Set(),
  memoShown: false,
  swap: null,                     // première carte touchée pour un échange
  sheet: null,                    // 'menu' | 'regles'
  dialog: null,
  dismissed: new Set(),           // cartes montrées que ce joueur a refermées
  lastEvent: null,
  peekUntil: 0,
  flipAt: 0,
  holdUntil: new Map(),
  revealEnd: new Map(),           // id d'une révélation -> heure à laquelle elle se recache
  // Heures des événements à animer (0 : rien à animer)
  flightAt: 0,                    // dernière carte retournée
  launch: false,                  // vol à lancer au prochain dessin
  dealtAt: 0,
  endAt: 0,
  readyAt: new Map(),             // joueur -> heure de son « prêt »
  reactOpen: false,
  reactUntil: 0,                  // la barre de réactions se referme seule
  reactedAt: 0,
  picked: null,                   // { slot, at } : dernière carte touchée
  swapped: null,                  // { a, b, at }
  joined: new Map(),              // joueur -> heure d'arrivée
  sheetShown: { label: null, at: 0 },
};

const net = { source: null, lastMessage: 0, downSince: 0, retry: null };

/* ---------- Petits outils ---------- */

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value') el.value = value;
    else if (key === 'checked' || key === 'disabled') el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
  return el;
}

function button(label, onclick, { kind = '', disabled = false, k, countdown, title, always = false } = {}) {
  // countdown : { id: 'peek' ou numéro de révélation, text: libellé sans le temps }
  return h('button', {
    type: 'button',
    class: `bouton ${kind}`,
    disabled: disabled || (ui.busy && !always),
    'data-k': k || label,
    'aria-label': title,
    'data-countdown': countdown && countdown.id,
    'data-text': countdown && countdown.text,
    onclick,
  }, label);
}

const RANK_NAMES = { A: 'As', J: 'Valet', Q: 'Dame', K: 'Roi' };
const SUIT_NAMES = { coeur: 'cœur', carreau: 'carreau', trefle: 'trèfle', pique: 'pique' };

function cardName(card) {
  const [, rank, suit] = card.split('/')[1].split('_');
  return `${RANK_NAMES[rank] || rank} de ${SUIT_NAMES[suit]}`;
}

function cardEl(card, extra = '') {
  return h('span', { class: `carte ${extra}` },
    h('img', {
      src: card ? `cartes/${card}.png` : BACK,
      alt: card ? cardName(card) : 'carte cachée',
      width: 750, height: 1050, draggable: 'false',
    }));
}

/** Avatar d'un joueur : un animal sur une pastille de couleur. */
function avatarEl(player, extra = '') {
  return h('span', {
    class: `avatar teint-${player.avatar.color} ${extra}`,
    'aria-hidden': 'true',
    'data-avatar': player.id,
  }, S.choices.animals[player.avatar.animal]);
}

let preloaded = null;
function preload() {
  if (preloaded) return;
  const suits = [['coeurs', 'coeur'], ['carreaux', 'carreau'], ['trefles', 'trefle'], ['piques', 'pique']];
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  preloaded = suits.flatMap(([folder, suit]) => ranks.map((rank, i) => {
    const img = new Image();
    img.src = `cartes/${folder}/${String(i + 1).padStart(2, '0')}_${rank}_${suit}.png`;
    return img;
  }));
}

function toast(text, kind = '', ms = 3500, player = null) {
  const el = h('div', { class: `toast ${kind}` }, player && avatarEl(player), h('span', null, text));
  $toasts.append(el);
  while ($toasts.children.length > 3) $toasts.firstChild.remove();
  setTimeout(() => el.remove(), ms);
}

/** Vibration (Android) ; sans effet là où le navigateur ne la gère pas, comme sur iPhone. */
function buzz(pattern) {
  if (!press.used) return;        // refusée par le navigateur avant le premier appui
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* facultatif */ }
}

/** Éclair doré sur les bords de l'écran : prévient aussi les téléphones qui ne vibrent pas. */
function flash() {
  let el = document.getElementById('eclair');
  if (!el) {
    el = h('div', { id: 'eclair', 'aria-hidden': 'true' });
    document.body.append(el);
  }
  el.classList.remove('on');
  void el.offsetWidth;
  el.classList.add('on');
}

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const me = () => S.players.find(p => p.id === S.you.id);
const isHost = () => S.hostId === S.you.id;
const secondsLeft = until => Math.max(0, Math.ceil((until - Date.now()) / 1000));
const peeking = () => (S && S.you.peek && ui.peekUntil > Date.now() ? S.you.peek : null);
const scopeKey = () => (S ? `${S.round}:${S.phase}:${S.flipped}` : '');

/* ---------- Réseau ---------- */

class ApiError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

async function api(path, body, timeout = 15_000) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeout);
  let response, data;
  try {
    response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: abort.signal,
    });
    data = await response.json();
  } catch {
    throw new ApiError('Pas de réponse du serveur. Vérifie ta connexion et réessaie.', 'reseau');
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new ApiError(data.error || 'Le serveur a refusé la demande.', data.code);
  return data;
}

const isGone = error => error.code === 'inconnue' || error.code === 'session';

async function act(type, extra = {}) {
  if (ui.busy || !session) return false;
  const current = session;
  ui.busy = true;
  render();
  try {
    const { state } = await api('api/action', { ...current, type, ...extra });
    if (session !== current) return false;
    if (state) applyState(state);
    return true;
  } catch (error) {
    if (session !== current) return false;
    if (isGone(error)) leaveRoom(error.message);
    else if (error.code !== 'perime') toast(error.message, 'probleme');
    return false;
  } finally {
    ui.busy = false;
    render();
  }
}

async function enter(path, body) {
  if (ui.busy) return;
  ui.busy = true;
  home.error = '';
  render();
  try {
    // Un serveur gratuit endormi peut mettre une minute à répondre.
    const result = await api(path, body, 75_000);
    save(NAME_STORE, home.name.trim());
    startSession({ code: result.code, token: result.token });
  } catch (error) {
    home.error = error.message;
  } finally {
    ui.busy = false;
    render();
  }
}

function startSession(next) {
  session = next;
  save(STORE, session);
  S = null;
  ui.lastEvent = null;
  history.replaceState(null, '', `?partie=${session.code}`);
  preload();
  openStream();
  keepAwake();
}

function closeStream() {
  clearTimeout(net.retry);
  net.retry = null;
  if (net.source) net.source.close();
  net.source = null;
}

function leaveRoom(message = '') {
  closeStream();
  session = null;
  S = null;
  save(STORE, null);
  Object.assign(ui, { sheet: null, dialog: null, reactOpen: false, memoShown: false, swap: null, lastEvent: null, peekUntil: 0 });
  ui.selected.clear();
  ui.dismissed.clear();
  forgetFaces();
  shows.clear();
  clearFx();
  Object.assign(ui, { flightAt: 0, launch: false });
  home.at = Date.now();
  net.downSince = 0;
  home.error = message;
  home.code = '';
  history.replaceState(null, '', location.pathname);
  render();
}

function openStream() {
  closeStream();
  if (!session) return;
  net.lastMessage = Date.now();
  const query = new URLSearchParams(session);
  const source = new EventSource(`api/flux?${query}`);
  net.source = source;
  const on = (name, fn) => source.addEventListener(name, event => {
    if (net.source !== source) return;
    net.lastMessage = Date.now();
    const wasDown = net.downSince;
    net.downSince = 0;
    fn(JSON.parse(event.data));
    if (wasDown) render();
  });
  on('etat', state => { applyState(state); render(); });
  on('ping', () => {});
  on('reaction', ({ playerId, reaction }) => {
    if (S && playerId !== S.you.id) showReaction(playerId, reaction);     // la sienne est déjà affichée
  });
  on('sorti', ({ reason }) => leaveRoom(reason));
  source.onerror = () => {
    if (net.source !== source) return;
    net.downSince = net.downSince || Date.now();
    // Le navigateur réessaie seul, sauf si la réponse était une erreur.
    if (source.readyState === EventSource.CLOSED) reconnectLater();
  };
}

function reconnectLater() {
  clearTimeout(net.retry);
  net.retry = setTimeout(resume, 2500);
}

/** Vérifie que la place existe toujours, puis rouvre le temps réel. */
async function resume() {
  if (!session) return;
  const current = session;
  try {
    const { state } = await api(`api/etat?${new URLSearchParams(current)}`, null, 75_000);
    if (session !== current) return;
    applyState(state);
    preload();
    openStream();
    render();
  } catch (error) {
    if (session !== current) return;
    if (error.code === 'inconnue') leaveRoom('Cette partie n’existe plus. Le serveur a peut-être redémarré : créez-en une nouvelle.');
    else if (isGone(error)) leaveRoom(error.message);
    else {
      net.downSince = net.downSince || Date.now();
      render();
      reconnectLater();
    }
  }
}

function applyState(state) {
  if (!session || state.code !== session.code) return;
  if (S && state.version < S.version) return;      // réponse arrivée en retard
  const before = S;
  S = state;
  const now = Date.now();

  if (!before || before.round !== state.round || before.phase !== state.phase) {
    ui.selected.clear();
    ui.dismissed.clear();
    ui.memoShown = false;
    ui.swap = null;
    ui.sheet = null;
    window.scrollTo(0, 0);
  }
  if (before && before.flipped !== state.flipped) {
    ui.selected.clear();
    if (state.flipped > before.flipped) {
      const animate = !isCalm() && !document.hidden;
      ui.flightAt = animate ? now : 0;
      ui.launch = animate;
      buzz([180, 70, 180]);
      flash();
    }
  }
  noteEvents(before, state, now);
  const known = new Set(before ? before.reveals.map(r => r.id) : []);
  const fresh = state.reveals.filter(r => !known.has(r.id));
  if (fresh.length) {
    ui.sheet = null;
    ui.reactOpen = false;         // la fenêtre des cartes montrées a sa propre barre
  }
  if (before && fresh.some(r => r.playerId !== state.you.id)) buzz(70);
  if (before && before.flipped !== state.flipped) planShows([], now);
  for (const r of planShows(state.reveals, now)) {
    const { kind } = judge(r, state.current);
    const wait = shows.get(r.playerId).verdictAt - now;
    if (before && wait > 0) setTimeout(() => buzz(kind === 'bonne' ? [50, 50, 50, 50, 140] : 260), wait);
  }
  // Les annonces d'arrivée ne doivent pas masquer la table.
  if (before && before.phase !== state.phase) {
    $toasts.querySelectorAll('.toast:not(.alerte):not(.probleme)').forEach(el => el.remove());
  }
  if (ui.dialog && ui.dialog.scope && ui.dialog.scope !== scopeKey()) ui.dialog = null;

  ui.peekUntil = state.you.peek ? now + state.you.peek.remainingMs : 0;
  ui.flipAt = now + state.flipWaitMs;
  ui.holdUntil = new Map(state.reveals.map(r => [r.id, now + r.holdMs]));
  ui.revealEnd = new Map(state.reveals.map(r => [r.id, now + r.remainingMs]));

  const newest = state.events.length ? state.events[state.events.length - 1].id : 0;
  if (ui.lastEvent !== null) {
    state.events
      .filter(e => e.id > ui.lastEvent)
      .filter(e => e.kind === 'regard' || (['arrivee', 'depart', 'hote'].includes(e.kind) && e.playerId !== state.you.id))
      .slice(-3)
      .forEach(e => {
        const alert = e.kind === 'regard';
        toast(e.text, alert ? 'alerte' : '', alert ? 6000 : 3500, state.players.find(p => p.id === e.playerId));
        if (alert) buzz(80);
      });
  }
  ui.lastEvent = newest;
}

/** Prêt pour la suite : cartes mémorisées, puis « Prêt » à chaque carte. */
const isReady = (player, state) => (state.phase === 'memo' ? player.memorized : player.ready);

/** Retient l'heure de ce qui vient de se passer, pour l'animer. */
function noteEvents(before, state, now) {
  if (!before || before.round !== state.round) {
    forgetFaces();
    Object.assign(ui, { picked: null, swapped: null, endAt: 0 });
    ui.dealtAt = before && state.phase === 'memo' ? now : 0;
  }
  if (!before) return;
  if (before.phase !== state.phase) {
    ui.endAt = state.phase === 'fin' ? now : 0;
    if (state.phase === 'fin') suitRain();
    else if (state.phase !== 'jeu') clearFx();
  }
  for (const p of state.players) {
    if (!before.players.some(q => q.id === p.id)) ui.joined.set(p.id, now);
  }
  for (const p of state.players) {
    const was = before.players.find(q => q.id === p.id);
    if (was && isReady(p, state) && !isReady(was, before)) ui.readyAt.set(p.id, now);
  }
  if (before.round === state.round && before.you.hand && state.you.hand) {
    const moved = [0, 1, 2, 3].filter(i => before.you.hand[i] !== state.you.hand[i]);
    if (moved.length === 2) ui.swapped = { a: moved[0], b: moved[1], at: now };
  }
}

/* ---------- Actions de l'interface ---------- */

function ask({ title, text, confirm, danger = false, scoped = true, run }) {
  ui.sheet = null;
  ui.dialog = { title, text, confirm, danger, run, scope: scoped ? scopeKey() : null };
  render();
}

async function share() {
  const url = `${location.origin}${location.pathname}?partie=${S.code}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: 'La Pyramide', text: `Rejoins ma partie ${S.code}`, url });
      return;
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Lien copié. Colle-le dans votre conversation.');
  } catch {
    toast(`Envoie ce lien : ${url}`, '', 10_000);
  }
}

/** Envoi sans attendre : la réaction s'affiche tout de suite chez soi. */
function react(reaction) {
  const now = Date.now();
  if (!session || !S || now - ui.reactedAt < 300) return;
  ui.reactedAt = now;
  ui.reactUntil = now + 4000;
  const current = session;
  showReaction(S.you.id, reaction);
  api('api/action', { ...current, type: 'reagir', reaction }).catch(error => {
    if (session === current && isGone(error)) leaveRoom(error.message);
  });
}

function closeReactions() {
  ui.reactOpen = false;
  const bar = $app.querySelector('.reactions.volet');
  if (bar) bar.remove();
  const opener = $app.querySelector('[data-k="reagir"]');
  if (opener) opener.setAttribute('aria-expanded', 'false');
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Boutons + et − : chaque appui compte, même si le serveur n'a pas encore répondu.
 * La valeur voulue s'affiche tout de suite, puis elle est envoyée.
 */
async function step(name, delta, min, max) {
  const value = ui.wanted[name] ?? S.options[name];
  const target = Math.min(max, Math.max(min, value + delta));
  if (target === value) return;
  ui.wanted[name] = target;
  render();
  if (ui.stepping) return;
  ui.stepping = true;
  try {
    while (session && S && S.phase === 'salon') {
      const [next] = Object.entries(ui.wanted);
      if (!next) break;
      if (ui.busy) { await pause(40); continue; }
      if (!await act('options', { [next[0]]: next[1] })) break;     // refusé : retour à la valeur du serveur
      if (ui.wanted[next[0]] === next[1]) delete ui.wanted[next[0]];
    }
  } finally {
    ui.wanted = {};
    ui.stepping = false;
    render();
  }
}

async function chooseAvatar(change) {
  while (ui.busy) await pause(40);
  if (await act('avatar', change)) save(AVATAR_STORE, me().avatar);
}

function toggleCard(slot) {
  if (!ui.selected.delete(slot)) ui.selected.add(slot);
  ui.picked = { slot, at: Date.now() };
  render();
}

/** Pendant la mémorisation : toucher deux cartes les échange. */
function swapCard(slot) {
  if (ui.busy) return;
  const first = ui.swap;
  if (first === null || first === slot) {
    ui.swap = first === null ? slot : null;
    ui.picked = { slot, at: Date.now() };
    return render();
  }
  const order = S.you.hand.slice();
  [order[first], order[slot]] = [order[slot], order[first]];
  ui.swap = null;
  act('ranger', { order });
}

const selectedSlots = () => [...ui.selected].sort((a, b) => a - b);

function chosenNumbers(slots) {
  const n = slots.map(s => s + 1);
  return n.length === 1 ? String(n[0]) : `${n.slice(0, -1).join(', ')} et ${n[n.length - 1]}`;
}

function slotsText(slots) {
  const n = slots.map(s => s + 1);
  if (n.length === 1) return `la carte ${n[0]}`;
  return `les cartes ${n.slice(0, -1).join(', ')} et ${n[n.length - 1]}`;
}

async function sendSelection(type) {
  const slots = selectedSlots();
  if (await act(type, { slots })) {
    ui.selected.clear();
    render();
  }
}

function askPeek() {
  const slots = selectedSlots();
  const cost = plural(slots.length, 'gorgée');
  ask({
    title: `Regarder ${slotsText(slots)} ?`,
    text: `Ça te coûte ${cost}, et tout le monde sera prévenu.`,
    confirm: `Regarder pour ${cost}`,
    run: () => sendSelection('regarder'),
  });
}

function askFirstFlip() {
  const late = S.players.filter(p => !p.memorized).map(p => p.name);
  const run = () => act('retourner', { expected: 0 });
  if (!late.length) return run();
  ask({
    title: 'Commencer maintenant ?',
    text: `Pas encore prêt : ${late.join(', ')}. La mémorisation gratuite s’arrête pour tout le monde à la première carte.`,
    confirm: 'Commencer quand même',
    run,
  });
}

function askAdvance() {
  const recitation = S.phase === 'jeu' && S.options.recitation;
  const unfinished = S.phase === 'recitation'
    ? S.players.filter(p => p.cards.some(c => !c)).map(p => p.name) : [];
  const phase = S.phase;
  ask({
    title: recitation ? 'Passer à la récitation ?' : 'Terminer la partie ?',
    text: unfinished.length
      ? `Cartes pas encore toutes retournées : ${unfinished.join(', ')}. Tout sera dévoilé.`
      : phase === 'jeu'
        ? 'Vérifiez que tout le monde a fini avec la dernière carte.'
        : 'Toutes les cartes seront visibles.',
    confirm: recitation ? 'Passer à la récitation' : 'Terminer la partie',
    run: () => act('suite', { phase }),
  });
}

function askKick(player) {
  ask({
    title: `Retirer ${player.name} ?`,
    text: 'Ses cartes seront retirées de la partie.',
    confirm: 'Retirer', danger: true, scoped: false,
    run: () => act('exclure', { target: player.id }),
  });
}

function askQuit() {
  ask({
    title: 'Quitter la partie ?',
    text: S.phase === 'salon' ? 'Tu pourras revenir avec le même code.' : 'Tes cartes seront perdues.',
    confirm: 'Quitter', danger: true, scoped: false,
    run: async () => {
      const current = session;
      closeStream();
      try { await api('api/action', { ...current, type: 'quitter' }); } catch { /* on part quand même */ }
      if (session === current) leaveRoom();
    },
  });
}

/* ---------- Écrans ---------- */

function homeScreen() {
  const submit = event => {
    event.preventDefault();
    const code = home.code.trim().toUpperCase();
    if (!home.name.trim()) home.error = 'Écris ton prénom.';
    else if (code.length !== 4) home.error = 'Le code de partie fait 4 caractères. Sinon, crée une partie.';
    else {
      const token = session && session.code === code ? session.token : undefined;
      return enter('api/rejoindre', { name: home.name, code, token, avatar: load(AVATAR_STORE) });
    }
    render();
  };
  const create = () => {
    if (!home.name.trim()) { home.error = 'Écris ton prénom.'; return render(); }
    enter('api/creer', { name: home.name, avatar: load(AVATAR_STORE) });
  };
  // La pyramide se pose carte par carte, puis le sommet se retourne.
  let dealt = 0;
  const front = [3, 2, 1].map(n => h('div', { class: 'rangee' }, Array.from({ length: n }, () => {
    const card = n === 1
      ? flipCard('accueil', 'coeurs/01_A_coeur', { first: home.at + 1050 })
      : cardEl(null);
    return play(card, 'donne', home.at + dealt++ * 90, 460);
  }))).reverse();
  return h('main', { class: 'page accueil' },
    h('div', { class: 'fronton', 'aria-hidden': 'true' },
      front),
    h('h1', { class: 'centre' }, 'La Pyramide'),
    home.error && h('p', { class: 'erreur', role: 'alert' }, home.error),
    h('form', { class: 'formulaire', onsubmit: submit, novalidate: true },
      h('label', { class: 'champ' }, 'Ton prénom',
        h('input', {
          type: 'text', value: home.name, maxlength: 16, autocomplete: 'nickname', 'data-k': 'nom',
          enterkeyhint: 'next', oninput: e => { home.name = e.target.value; },
        })),
      h('label', { class: 'champ' }, 'Code de la partie',
        h('input', {
          type: 'text', class: 'code', value: home.code, maxlength: 4, autocomplete: 'off',
          autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', 'data-k': 'code',
          enterkeyhint: 'go',
          oninput: e => {
            home.code = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
            if (e.target.value !== home.code) e.target.value = home.code;
          },
        })),
      h('button', { type: 'submit', class: 'bouton principal', disabled: ui.busy, 'data-k': 'rejoindre' },
        ui.busy ? 'Connexion…' : 'Rejoindre la partie')),
    h('div', { class: 'separation formulaire' }, button('Créer une partie', create)));
}

const REACTION_NAMES = ['Mort de rire', 'Choqué', 'Menteur', 'Bravo', 'En feu', 'Santé', 'En pleurs'];

function reactionBar(kind) {
  return h('div', { class: `reactions ${kind}`, role: 'group', 'aria-label': 'Réactions' },
    S.choices.reactions.map((emoji, i) => h('button', {
      type: 'button', class: 'reaction', 'aria-label': REACTION_NAMES[i], 'data-k': `reaction-${kind}-${i}`,
      onclick: () => react(i),
    }, emoji)));
}

/** Les joueurs autour de la table : un anneau doré quand ils sont prêts. */
function seatsEl() {
  const showing = p => S.reveals.some(r => r.playerId === p.id);
  const done = S.phase === 'jeu' && S.flipped === S.total;
  const status = p => (!p.online ? 'déconnecté' : isReady(p, S) && !done ? 'prêt' : showing(p) ? 'montre ses cartes' : 'pas prêt');
  return h('button', {
    type: 'button', class: 'tablee', 'data-k': 'tablee',
    'aria-label': `Joueurs : ${S.players.map(p => (done ? p.name : `${p.name} ${status(p)}`)).join(', ')}`,
    onclick: () => { ui.sheet = 'menu'; render(); },
  }, S.players.map(p => {
    const ready = p.online && isReady(p, S) && !done;
    return h('span', { class: 'siege' },
      play(avatarEl(p, `${ready ? 'pret' : ''} ${p.online ? '' : 'parti'} ${showing(p) ? 'montreur' : ''}`),
        'rebondit-fort', ui.readyAt.get(p.id), 420),
      h('span', { class: 'prenom' }, p.id === S.you.id ? 'Toi' : p.name));
  }));
}

function topBar() {
  return h('header', { class: 'barre' },
    h('button', { type: 'button', class: 'bouton petit', onclick: share, 'data-k': 'partager', 'aria-label': `Partager la partie ${S.code}` },
      'Partie', h('span', { class: 'code' }, S.code)),
    h('button', {
      type: 'button', class: 'bouton petit rond', 'data-k': 'reagir', 'aria-label': 'Réagir',
      'aria-expanded': String(ui.reactOpen),
      onclick: () => {
        ui.reactOpen = !ui.reactOpen;
        ui.reactUntil = Date.now() + 6000;
        render();
      },
    }, S.choices.reactions[0]),
    button(`Joueurs (${S.players.length})`, () => { ui.sheet = 'menu'; render(); }, { kind: 'petit', k: 'menu' }),
    ui.reactOpen && reactionBar('volet'));
}

function playerList() {
  return h('ul', { class: 'liste' }, S.players.map(p =>
    play(h('li', { class: p.online ? '' : 'absent' },
      avatarEl(p),
      h('span', { class: 'nom' }, p.name, p.id === S.you.id ? ' (toi)' : ''),
      !p.online && h('span', { class: 'etiquette' }, 'déconnecté'),
      S.reveals.some(r => r.playerId === p.id) && h('span', { class: 'etiquette' }, 'montre ses cartes'),
      S.phase === 'jeu' && p.online && p.ready && h('span', { class: 'etiquette' }, 'prêt'),
      p.id === S.hostId && h('span', { class: 'etiquette' }, 'hôte'),
      p.id === S.you.id &&
        button('Avatar', () => { ui.sheet = 'avatar'; render(); }, { kind: 'petit', k: 'avatar', title: 'Changer mon avatar' }),
      isHost() && p.id !== S.you.id &&
        button('Retirer', () => askKick(p), { kind: 'petit', k: `retirer-${p.id}` })),
    'arrive', ui.joined.get(p.id), 420)));
}

function lobbyScreen() {
  const { minFloors, maxFloors, maxDecks, recitation } = S.options;
  const { floors, decks } = { ...S.options, ...ui.wanted };
  // Réglage chiffré : l'hôte a les boutons, les autres voient seulement la valeur.
  const stepper = (label, name, value, min, max, keys) => h('div', { class: 'compteur' },
    isHost() && button('−', () => step(name, -1, min, max), { always: true, disabled: value <= min, k: keys[0], title: `Moins : ${label}` }),
    h('output', { 'data-k': keys[2] }, String(value)),
    isHost() && button('+', () => step(name, 1, min, max), { always: true, disabled: value >= max, k: keys[1], title: `Plus : ${label}` }));
  const cards = floors * (floors + 1) / 2;
  const alone = S.players.length < 2;
  const host = S.players.find(p => p.id === S.hostId);
  return h('main', { class: 'page' },
    topBar(),
    h('section', { class: 'centre' },
      h('p', { class: 'discret' }, 'Code de la partie'),
      h('p', { class: 'grand-code' }, S.code),
      button('Envoyer le lien aux amis', share)),
    h('section', null, h('h2', null, 'Autour de la table'), playerList()),
    h('section', { class: 'reglage' },
      h('div', null,
        h('h3', null, 'Étages de la pyramide'),
        h('p', { class: 'discret' }, `${cards} cartes. Maximum ${maxFloors} étages à ${plural(S.players.length, 'joueur')}.`)),
      stepper('étages', 'floors', floors, minFloors, maxFloors, ['moins', 'plus', 'etages'])),
    h('section', { class: 'reglage' },
      h('div', null,
        h('h3', null, 'Paquets de cartes'),
        h('p', { class: 'discret' }, decks > 1
          ? `${decks * 52} cartes mélangées. Une même carte peut sortir ${decks} fois.`
          : '52 cartes, toutes différentes.')),
      stepper('paquets', 'decks', decks, 1, maxDecks, ['paquet-moins', 'paquet-plus', 'paquets'])),
    h('label', { class: 'interrupteur' },
      h('span', null, h('strong', { class: 'titre-reglage' }, 'Récitation à la fin'),
        h('span', { class: 'discret' }, 'Chacun redit ses 4 cartes de mémoire.')),
      h('input', {
        type: 'checkbox', checked: recitation, disabled: !isHost() || ui.busy, 'data-k': 'recitation',
        onchange: e => act('options', { recitation: e.target.checked }),
      })),
    h('div', { class: 'pied' },
      button('Comment on joue ?', () => { ui.sheet = 'regles'; render(); }),
      isHost()
        ? [button('Distribuer les cartes', () => act('lancer'), { kind: 'principal', disabled: alone }),
          alone && h('p', { class: 'consigne' }, 'Il faut au moins 2 joueurs.')]
        : h('p', { class: 'consigne' }, `${host.name} lancera la partie.`)));
}

const DEAL_STEP_MS = 26;
const isFlying = () => Date.now() - ui.flightAt < FLIGHT.end;

function pyramidEl() {
  const floors = S.pyramid.length;
  const flying = isFlying();
  let dealt = 0;
  const el = h('div', { class: 'pyramide', role: 'img', 'aria-label': `Pyramide de ${floors} étages, ${S.flipped} cartes retournées sur ${S.total}` });
  el.style.setProperty('--n', floors);
  // De bas en haut, dans l'ordre où les cartes sont posées puis retournées.
  for (let row = 0; row < floors; row++) {
    el.prepend(h('div', { class: 'rangee' }, S.pyramid[row].map((card, col) => {
      const current = S.current && S.current.row === row && S.current.col === col;
      const item = cardEl(card, `${current ? 'courante' : ''} ${current && flying ? 'vide' : ''}`);
      item.dataset.pos = `${row}-${col}`;
      return play(item, 'donne', ui.dealtAt && ui.dealtAt + dealt++ * DEAL_STEP_MS, 460);
    })));
  }
  return el;
}

function handSlot(slot, card, { selectable, swappable }) {
  const active = selectable || swappable;
  const chosen = swappable ? ui.swap === slot : selectable && ui.selected.has(slot);
  return h('button', {
    type: 'button',
    class: `emplacement ${chosen ? 'choisie' : ''}`,
    disabled: !active,
    'aria-pressed': active ? String(chosen) : undefined,
    'data-k': `main-${slot}`,
    onclick: () => (swappable ? swapCard(slot) : toggleCard(slot)),
  }, animateHandCard(flipCard(`main:${slot}`, card, { delay: slot * 70 }), slot, chosen),
  h('span', { class: 'numero' }, String(slot + 1)));
}

/** Une seule animation à la fois : échange, carte touchée, ou distribution. */
function animateHandCard(el, slot, chosen) {
  const { swapped, picked } = ui;
  if (swapped && (slot === swapped.a || slot === swapped.b) && Date.now() - swapped.at < 380) {
    const from = slot === swapped.a ? swapped.b : swapped.a;
    el.style.setProperty('--dx', String(from - slot));
    return play(el, slot === swapped.a ? 'glisse-dessus' : 'glisse-dessous', swapped.at, 380);
  }
  if (picked && picked.slot === slot && Date.now() - picked.at < 200) {
    return play(el, chosen ? 'leve' : 'baisse', picked.at, 200);
  }
  return play(el, 'donne', ui.dealtAt && ui.dealtAt + S.total * DEAL_STEP_MS + slot * 110, 460);
}

function handPanel() {
  const memorising = S.phase === 'memo' && !S.you.memorized;
  const peek = peeking();
  const mine = S.reveals.find(r => r.playerId === S.you.id);
  const visible = new Map();
  if (memorising && ui.memoShown && S.you.hand) S.you.hand.forEach((c, i) => visible.set(i, c));
  if (peek) peek.cards.forEach(c => visible.set(c.slot, c.card));
  if (mine) mine.cards.forEach(c => visible.set(c.slot, c.card));

  const n = ui.selected.size;
  const total = S.total;
  const done = S.flipped === total;
  const ready = S.players.filter(p => p.memorized).length;
  let hint;
  let actions = null;
  let readyButton = null;

  if (memorising) {
    hint = ui.memoShown
      ? ui.swap === null
        ? 'Touche deux cartes pour les échanger.'
        : `Touche la carte à échanger avec la ${ui.swap + 1}.`
      : 'Cache ton écran. Tu ne les vois gratuitement que maintenant.';
    actions = ui.memoShown
      ? button('J’ai mémorisé', () => act('memorise'), { kind: 'principal' })
      : button('Voir mes 4 cartes', () => { ui.memoShown = true; render(); }, { kind: 'principal' });
  } else {
    const peekButton = peek
      ? button(`Recacher (${secondsLeft(ui.peekUntil)} s)`, () => act('cacher'), { k: 'cacher', countdown: { id: 'peek', text: 'Recacher' } })
      : button(n ? `Regarder (${plural(n, 'gorgée')})` : 'Regarder', askPeek, { disabled: !n, k: 'regarder' });
    if (S.phase === 'memo') {
      hint = `${ready} sur ${S.players.length} prêts. Touche une carte si tu veux la revoir.`;
      actions = peekButton;
    } else {
      const online = S.players.filter(p => p.online);
      const waitingFor = online.filter(p => !p.ready).map(p => p.name);
      hint = n
        ? `${n > 1 ? 'Cartes' : 'Carte'} ${chosenNumbers(selectedSlots())} ${n > 1 ? 'choisies' : 'choisie'}.`
        : done
          ? isHost() ? 'Dernière carte retournée.' : 'Dernière carte. L’hôte passera à la suite.'
          : S.you.ready
            ? waitingFor.length ? `On attend : ${waitingFor.join(', ')}.` : 'Carte suivante…'
            : 'Touche une carte pour la montrer ou la revoir.';
      actions = h('div', { class: 'duo' },
        peekButton,
        button(n > 1 ? `Montrer les ${n}` : 'Montrer à tous', () => sendSelection('montrer'), { disabled: !n, k: 'montrer' }));
      if (!done) {
        const count = `${online.length - waitingFor.length}/${online.length}`;
        readyButton = button(
          S.you.ready ? `Prêt ✓ ${count} · annuler` : isHost() ? `Prêt (${count})` : `Prêt pour la suite (${count})`,
          () => act('pret', { expected: S.flipped, value: !S.you.ready }),
          { kind: S.you.ready ? '' : 'principal', k: 'pret' });
        readyButton.setAttribute('aria-pressed', String(S.you.ready));
        play(readyButton, 'rebondit', Math.max(0, ...ui.readyAt.values()), 320);
      }
    }
  }

  let hostAction = null;
  if (isHost()) {
    const waiting = ui.flipAt > Date.now();
    if (S.phase === 'memo') {
      hostAction = button('Retourner la première carte', askFirstFlip,
        { kind: ready === S.players.length ? 'principal' : '', k: 'premiere' });
    } else if (!done) {
      hostAction = button('Passer sans attendre', () => act('retourner', { expected: S.flipped }),
        { disabled: waiting, k: 'suivante' });
    } else {
      hostAction = button(S.options.recitation ? 'Passer à la récitation' : 'Terminer la partie',
        askAdvance, { kind: 'principal', disabled: waiting, k: 'avancer' });
    }
  }

  return h('section', { class: 'main-joueur', 'aria-label': 'Tes cartes' },
    seatsEl(),
    h('div', { class: 'cartes-main' }, [0, 1, 2, 3].map(slot =>
      handSlot(slot, visible.get(slot) || null,
        { selectable: !memorising, swappable: memorising && ui.memoShown }))),
    h('p', { class: 'consigne' }, hint),
    actions,
    // En jeu : « Prêt » pour tous, et l'hôte garde un moyen de forcer la suite.
    readyButton && (hostAction ? h('div', { class: 'duo' }, readyButton, hostAction) : readyButton),
    !readyButton && hostAction && h('div', { class: 'hote-action' }, hostAction));
}

function tableScreen() {
  const current = S.current;
  const hidden = S.reveals.length > 0 && S.reveals.every(r => ui.dismissed.has(r.id));
  const scene = h('div', { class: 'scene' });
  // La table chauffe à mesure que l'on monte dans la pyramide.
  scene.style.setProperty('--chaleur', String(current ? current.row / (S.pyramid.length - 1) : 0));
  const flipAt = ui.flightAt && ui.flightAt + FLIGHT.lift;
  scene.append(...[
      h('div', { class: 'annonce', 'aria-live': 'polite' },
        current
          ? [flipCard(`annonce:${S.flipped}`, current.card, { first: flipAt }),
            play(h('strong', null, cardName(current.card)), 'apparait', flipAt && flipAt + 380, 250)]
          : h('strong', null, 'Mémorisez vos cartes')),
      h('div', { class: 'repere' },
        h('strong', null, current ? `Étage ${current.row + 1}` : `${S.pyramid.length} étages`),
        h('span', { class: 'discret' }, current ? `carte ${S.flipped} sur ${S.total}` : `${S.total} cartes`)),
      hidden && h('div', { class: 'rappel' },
        button(`Montré par ${S.reveals.map(r => (r.playerId === S.you.id ? 'toi' : r.name)).join(', ')}`,
          () => { ui.dismissed.clear(); render(); }, { kind: 'petit principal', k: 'rappel' })),
      pyramidEl()].filter(Boolean));
  return h('main', { class: 'table' }, topBar(), scene, handPanel());
}

function handsList(interactive) {
  const ordered = [me(), ...S.players.filter(p => p.id !== S.you.id)];
  return ordered.map((p, rank) => {
    const mine = interactive && p.id === S.you.id;
    const chosen = mine ? selectedSlots().find(s => !p.cards[s]) : undefined;
    return h('section', { class: 'joueur-main' },
      h('h3', { class: 'avec-avatar' }, avatarEl(p), h('span', null, p.id === S.you.id ? `${p.name} (toi)` : p.name)),
      h('div', { class: 'cartes-main' }, p.cards.map((card, slot) =>
        h('button', {
          type: 'button',
          class: `emplacement ${chosen === slot ? 'choisie' : ''}`,
          disabled: !mine || Boolean(card),
          'data-k': `recite-${p.id}-${slot}`,
          onclick: () => {
            ui.selected.clear();
            ui.selected.add(slot);
            ui.picked = { slot, at: Date.now() };
            render();
          },
        }, flipCard(`recite:${p.id}:${slot}`, card, {
          delay: ui.endAt ? (rank * 4 + slot) * 60 : 0,
          first: ui.endAt && ui.endAt + (rank * 4 + slot) * 60,
        }), h('span', { class: 'numero' }, String(slot + 1))))),
      mine && p.cards.some(c => !c) && button(
        chosen === undefined ? 'Touche une carte à retourner' : `Retourner la carte ${chosen + 1}`,
        async () => { if (await act('reciter', { slot: chosen })) { ui.selected.clear(); render(); } },
        { kind: chosen === undefined ? '' : 'principal', disabled: chosen === undefined, k: 'reciter' }));
  });
}

function recitationScreen() {
  return h('main', { class: 'page' },
    topBar(),
    h('div', null,
      h('h2', null, 'Récitation'),
      h('p', { class: 'discret' }, 'Annonce ta carte à voix haute, puis retourne-la. Recommence pour les quatre.')),
    handsList(true),
    h('div', { class: 'pied' },
      isHost()
        ? button('Terminer la partie', askAdvance, { kind: 'principal' })
        : h('p', { class: 'consigne' }, 'L’hôte terminera la partie.')));
}

function endScreen() {
  return h('main', { class: 'page' },
    topBar(),
    h('h2', null, 'Partie terminée'),
    handsList(false),
    h('div', { class: 'pied' },
      isHost()
        ? button('Rejouer avec les mêmes joueurs', () => act('salon'), { kind: 'principal' })
        : h('p', { class: 'consigne' }, 'L’hôte peut relancer une partie.')));
}

/* ---------- Fenêtres superposées ---------- */

function sheet(label, ...content) {
  if (ui.sheetShown.label !== label) ui.sheetShown = { label, at: Date.now() };
  const { at } = ui.sheetShown;
  return play(h('div', { class: 'voile' },
    play(h('div', { class: 'feuille', role: 'dialog', 'aria-modal': 'true', 'aria-label': label, 'data-scroll': label }, content),
      'monte', at, 280)), 'apparait', at, 200);
}

function revealSheet() {
  if (!S.reveals.some(r => !ui.dismissed.has(r.id))) return null;
  // Les cartes de ce joueur d'abord, puis dans l'ordre où elles ont été montrées.
  const list = [...S.reveals].sort((a, b) =>
    (b.playerId === S.you.id) - (a.playerId === S.you.id) || a.id - b.id);
  const several = list.length > 1;
  return sheet('Cartes montrées',
    list.map(r => {
      const mine = r.playerId === S.you.id;
      const until = ui.holdUntil.get(r.id) || 0;
      const waiting = until > Date.now();
      const label = mine ? 'Recacher mes cartes' : `Recacher les cartes de ${r.name}`;
      const left = Math.max(0, (ui.revealEnd.get(r.id) || 0) - Date.now());
      const fill = h('span');
      fill.style.setProperty('--from', String(Math.min(1, left / r.totalMs)));
      fill.style.setProperty('animation-duration', `${left}ms`);
      return h('section', { class: `montre ${several ? 'serre' : ''}` },
        h('h2', { class: 'avec-avatar' }, avatarEl(S.players.find(p => p.id === r.playerId)),
          h('span', null, mine ? 'Tu montres' : `${r.name} montre`)),
        stageEl(r, S.current),
        h('div', { class: 'minuteur', 'aria-hidden': 'true' }, fill),
        (mine || isHost()) && button(
          waiting ? `${label} (${secondsLeft(until)} s)` : label,
          () => act('recacher', { target: r.playerId }),
          { kind: 'petit', disabled: waiting, k: `recacher-${r.playerId}`, countdown: waiting ? { id: r.id, text: label } : undefined }));
    }),
    h('p', { class: 'consigne' }, 'Retiens-les : elles gardent leur place.'),
    h('div', { class: 'pied-montre' },
      reactionBar('ligne'),
      button('Fermer', () => { S.reveals.forEach(r => ui.dismissed.add(r.id)); render(); },
        { kind: 'principal', k: 'fermer-montre' })));
}

function dialogSheet() {
  const d = ui.dialog;
  if (!d) return null;
  const close = () => { ui.dialog = null; render(); };
  return sheet(d.title,
    h('h2', null, d.title),
    h('p', null, d.text),
    button(d.confirm, () => { ui.dialog = null; d.run(); render(); },
      { kind: d.danger ? 'danger' : 'principal', k: 'confirmer' }),
    button('Annuler', close, { k: 'annuler' }));
}

function menuSheet() {
  const close = () => { ui.sheet = null; render(); };
  if (ui.sheet === 'regles') {
    return sheet('Règles du jeu',
      h('h2', null, 'Comment on joue'),
      h('ol', { class: 'regles' },
        h('li', null, 'Chacun reçoit 4 cartes cachées, rangées du 2 à l’As. On peut les échanger avant de les mémoriser avec leur place.'),
        h('li', null, 'L’hôte retourne la première carte, puis la pyramide se retourne de bas en haut.'),
        h('li', null, '« Je l’ai » et le compte des gorgées se font à voix haute.'),
        h('li', null, 'Si quelqu’un dit « bluff », touche la ou les cartes concernées, puis « Montrer à tous ». Elles se recachent seules après 10 secondes et restent dans ta main, à la même place.'),
        h('li', null, 'Quand chacun a fini de discuter, tout le monde touche « Prêt » : la carte suivante se retourne dès que le dernier est prêt, et les téléphones vibrent.'),
        h('li', null, 'Le bouton 😂 envoie une réaction à toute la table.'),
        h('li', null, 'Revoir une carte coûte 1 gorgée par carte, et tout le monde est prévenu.'),
        h('li', null, 'À la fin, si la récitation est activée, chacun redit ses cartes avant de les retourner.')),
      button('Fermer', close, { kind: 'principal', k: 'fermer' }));
  }
  if (ui.sheet === 'avatar') {
    const { animals, colors } = S.choices;
    const mine = me().avatar;
    const owner = i => S.players.find(p => p.id !== S.you.id && p.avatar.animal === i);
    return sheet('Mon avatar',
      h('h2', { class: 'avec-avatar' }, avatarEl(me(), 'grand'), h('span', null, 'Ton avatar')),
      h('div', { class: 'animaux', role: 'group', 'aria-label': 'Animal' }, animals.map((emoji, i) => h('button', {
        type: 'button', class: `animal ${i === mine.animal ? 'choisi' : ''}`, 'data-k': `animal-${i}`,
        disabled: Boolean(owner(i)), 'aria-pressed': String(i === mine.animal),
        'aria-label': owner(i) ? `${emoji}, pris par ${owner(i).name}` : emoji,
        onclick: () => chooseAvatar({ animal: i }),
      }, emoji))),
      h('div', { class: 'couleurs', role: 'group', 'aria-label': 'Couleur' }, Array.from({ length: colors }, (_, i) => h('button', {
        type: 'button', class: `couleur teint-${i} ${i === mine.color ? 'choisi' : ''}`, 'data-k': `couleur-${i}`,
        'aria-pressed': String(i === mine.color), 'aria-label': `Couleur ${i + 1}`,
        onclick: () => chooseAvatar({ color: i }),
      }))),
      button('C’est moi', close, { kind: 'principal', k: 'fermer' }));
  }
  if (ui.sheet !== 'menu') return null;
  return sheet('Joueurs',
    h('h2', null, 'Joueurs'),
    playerList(),
    h('h3', null, 'Ce qui s’est passé'),
    h('ul', { class: 'historique' }, S.events.slice(-12).reverse().map(e => h('li', null, e.text))),
    button('Fermer', close, { kind: 'principal', k: 'fermer' }),
    button('Comment on joue ?', () => { ui.sheet = 'regles'; render(); }),
    isHost() && S.phase !== 'salon' && button('Arrêter et revenir au salon', () => ask({
      title: 'Arrêter cette partie ?',
      text: 'Les cartes seront ramassées. Tout le monde reste dans le salon.',
      confirm: 'Revenir au salon', danger: true,
      run: () => act('salon'),
    })),
    button('Quitter la partie', askQuit, { kind: 'danger' }));
}

function banner() {
  if (net.downSince && Date.now() - net.downSince > 2500) {
    return h('div', { class: 'bandeau', role: 'alert' }, 'Connexion perdue. Nouvelle tentative…');
  }
  if (S && S.canClaimHost) {
    return h('div', { class: 'bandeau' }, 'L’hôte est déconnecté.',
      button('Devenir l’hôte', () => act('hote'), { kind: 'petit' }));
  }
  return null;
}

/* ---------- Dessin et horloge ---------- */

let drawnTimeKey = '';

/** Change quand un délai arrive à son terme et que l'écran doit être redessiné. */
function timeKey() {
  const now = Date.now();
  return [
    Boolean(peeking()),
    ui.flipAt <= now,
    [...ui.holdUntil.values()].map(t => t <= now).join(),
    Boolean(net.downSince && now - net.downSince > 2500),
    isFlying(),
  ].join('|');
}

function screen() {
  if (!session) return [homeScreen()];
  if (!S) {
    return [h('main', { class: 'page accueil centre' },
      h('h2', null, 'Connexion à la partie…'),
      button('Revenir à l’accueil', () => leaveRoom())), banner()];
  }
  const view = {
    salon: lobbyScreen, memo: tableScreen, jeu: tableScreen,
    recitation: recitationScreen, fin: endScreen,
  }[S.phase]();
  const overlay = dialogSheet() || menuSheet() || revealSheet();
  if (!overlay) ui.sheetShown = { label: null, at: 0 };
  return [view, banner(), overlay];
}

// L'écran est redessiné quand un autre joueur agit. Si un doigt est posé à ce
// moment-là, le bouton disparaîtrait avant la fin de l'appui et l'appui serait perdu :
// on attend donc que le doigt se lève (sans jamais attendre longtemps).
const press = { at: 0, waiting: false, used: false };

function releasePress() {
  setTimeout(() => {
    press.at = 0;
    if (press.waiting) render();
  }, 50);
}
document.addEventListener('pointerdown', () => { press.at = Date.now(); }, true);
document.addEventListener('pointerup', releasePress, true);
document.addEventListener('pointercancel', releasePress, true);
document.addEventListener('click', () => { press.used = true; }, true);

function render() {
  if (press.at && Date.now() - press.at < 700) {
    if (!press.waiting) setTimeout(() => { if (press.waiting) render(); }, 750);
    press.waiting = true;
    return;
  }
  press.waiting = false;
  const focus = document.activeElement && document.activeElement.dataset.k;
  const scrolls = new Map([...$app.querySelectorAll('[data-scroll]')].map(el => [el.dataset.scroll, el.scrollTop]));
  drawnTimeKey = timeKey();
  $app.replaceChildren(...screen().filter(Boolean));
  for (const el of $app.querySelectorAll('[data-scroll]')) el.scrollTop = scrolls.get(el.dataset.scroll) || 0;
  if (ui.launch && S && S.current) {
    ui.launch = false;
    const { row, col, card } = S.current;
    flyCard($app.querySelector(`[data-pos="${row}-${col}"]`), $app.querySelector('.scene'), card,
      col === 0 ? `Étage ${row + 1} : ${cardName(card)}` : cardName(card));
    setTimeout(render, FLIGHT.end + 10);
  }
  if (focus) {
    const target = $app.querySelector(`[data-k="${CSS.escape(focus)}"]`);
    if (target) {
      target.focus({ preventScroll: true });
      if (target.tagName === 'INPUT' && target.type === 'text') {
        target.setSelectionRange(target.value.length, target.value.length);
      }
    }
  }
}

setInterval(() => {
  if (!session) return;
  if (ui.reactOpen && Date.now() > ui.reactUntil && !press.at) closeReactions();
  if (timeKey() !== drawnTimeKey) return render();
  // Les comptes à rebours changent sans redessiner l'écran.
  for (const el of $app.querySelectorAll('[data-countdown]')) {
    const id = el.dataset.countdown;
    const end = id === 'peek' ? ui.peekUntil : ui.holdUntil.get(Number(id));
    const text = `${el.dataset.text} (${secondsLeft(end)} s)`;
    if (el.textContent !== text) el.textContent = text;
  }
}, 200);

// Relance le temps réel s'il est silencieux (téléphone sorti de veille, réseau changé).
setInterval(() => {
  if (session && net.source && Date.now() - net.lastMessage > 25_000) {
    net.downSince = net.downSince || Date.now();
    resume();
    net.lastMessage = Date.now();
  }
}, 4000);

// Signal régulier : empêche un hébergement gratuit de s'endormir en pleine partie.
setInterval(() => {
  if (session) api('api/action', { ...session, type: 'present' }).catch(() => {});
}, 4 * 60 * 1000);

let wakeLock = null;
async function keepAwake() {
  if (!session || !navigator.wakeLock || (wakeLock && !wakeLock.released)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* facultatif */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    ui.swap = null;
    ui.memoShown = false;       // les cartes ne restent pas affichées en arrière-plan
    if (session) render();
  } else if (session) {
    resume();
    keepAwake();
  }
});
document.addEventListener('pointerdown', keepAwake);
document.addEventListener('pointerdown', event => {
  // Toucher ailleurs referme les réactions, sans redessiner sous le doigt.
  if (ui.reactOpen && !event.target.closest('.reactions, [data-k="reagir"]')) closeReactions();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !session || !S) return;
  if (ui.reactOpen) ui.reactOpen = false;
  else if (ui.dialog) ui.dialog = null;
  else if (ui.sheet) ui.sheet = null;
  else S.reveals.forEach(r => ui.dismissed.add(r.id));
  render();
});

// Au chargement : on reprend la partie en cours, sauf si le lien en désigne une autre.
if (session && (!session.code || !session.token)) session = null;
if (session && urlCode && urlCode !== session.code) session = null;
if (session) {
  history.replaceState(null, '', `?partie=${session.code}`);
  render();
  resume();
  keepAwake();
} else {
  render();
}
