'use strict';
// Serveur web du jeu : fichiers statiques, actions en POST, temps réel par SSE.
// Les parties sont gardées en mémoire : un redémarrage du serveur les efface.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const game = require('./src/game');

const { GameError, LIMITS } = game;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/** Seuls les fichiers listés au démarrage peuvent être servis. */
function loadStatic(root) {
  const files = new Map();
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (TYPES[path.extname(entry.name)]) {
        const url = '/' + path.relative(root, full).split(path.sep).join('/');
        const type = TYPES[path.extname(entry.name)];
        // Les images et polices ne changent pas ; le code est toujours revérifié.
        const longCache = /\.(png|woff2)$/.test(url);
        files.set(url, { body: fs.readFileSync(full), type, longCache });
      }
    }
  })(root);
  return files;
}

function createServer(options = {}) {
  const clock = options.clock || Date.now;
  const maxRooms = options.maxRooms || 500;
  const pingMs = options.pingMs || 10_000;
  const idleMs = options.idleMs || 3 * 60 * 60 * 1000;
  const staticFiles = loadStatic(path.join(__dirname, 'public'));
  const rooms = new Map();       // code -> partie
  const streams = new Map();     // joueur.id -> Set de réponses SSE
  const timers = new Set();

  function later(ms, fn) {
    const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
    t.unref();
    timers.add(t);
  }

  function send(res, event, data) {
    if (!res.writableEnded && !res.destroyed) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }

  const scheduled = new WeakMap();   // partie -> numéros de cartes montrées déjà surveillés

  /** Prévient tout le monde au moment où des cartes montrées doivent se recacher. */
  function watchReveals(room, now) {
    let seen = scheduled.get(room);
    if (!seen) scheduled.set(room, (seen = new Set()));
    for (const r of room.reveals) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      later(Math.max(0, r.at + LIMITS.revealMs - now) + 100, () => {
        if (rooms.get(room.code) === room && game.expireReveals(room, clock())) broadcast(room);
      });
    }
  }

  function broadcast(room) {
    room.version++;
    room.touchedAt = clock();
    const now = clock();
    watchReveals(room, now);
    for (const player of room.players) {
      const set = streams.get(player.id);
      if (!set) continue;
      const state = game.view(room, player.id, now);
      for (const res of set) send(res, 'etat', state);
    }
  }

  /** Envoie un événement passager à toute la table, sans toucher à l'état. */
  function relay(room, event, data) {
    for (const player of room.players) {
      for (const res of streams.get(player.id) || []) send(res, event, data);
    }
  }

  /** Ferme les écrans d'un joueur parti, retiré ou connecté ailleurs. */
  function disconnect(playerId, reason) {
    const set = streams.get(playerId);
    if (!set) return;
    streams.delete(playerId);
    for (const res of set) {
      send(res, 'sorti', { reason });
      res.end();
    }
  }

  function getRoom(rawCode) {
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const room = rooms.get(code);
    if (!room) {
      throw new GameError('Aucune partie avec ce code. Vérifie-le auprès de l’hôte.', 'inconnue');
    }
    return room;
  }

  function authenticate(rawCode, token) {
    const room = getRoom(rawCode);
    const player = game.findByToken(room, token);
    if (!player) throw new GameError('Tu ne fais plus partie de cette partie.', 'session');
    return { room, player };
  }

  function sweep() {
    const now = clock();
    for (const [code, room] of rooms) {
      if (room.players.every(p => !p.online) && now - room.touchedAt > idleMs) rooms.delete(code);
    }
  }

  function create(body) {
    if (rooms.size >= maxRooms) sweep();
    if (rooms.size >= maxRooms) {
      throw new GameError('Trop de parties sont ouvertes. Réessaie plus tard.', 'complete');
    }
    let code;
    do code = game.randomCode(); while (rooms.has(code));
    const { room, player } = game.createRoom(code, body.name, clock(), body.avatar);
    rooms.set(code, room);
    return { code, token: player.token };
  }

  function join(body) {
    const room = getRoom(body.code);
    const known = game.findByToken(room, body.token);
    if (known) return { code: room.code, token: known.token };
    const before = new Set(room.players.map(p => p.id));
    const player = game.join(room, body.name, clock(), body.avatar);
    if (before.has(player.id)) {
      disconnect(player.id, 'Ta place a été reprise depuis un autre appareil.');
    }
    broadcast(room);
    return { code: room.code, token: player.token };
  }

  const ACTIONS = {
    options: (r, p, b) => game.setOptions(r, p, { floors: b.floors, decks: b.decks, recitation: b.recitation }),
    lancer: (r, p) => game.start(r, p),
    memorise: (r, p) => game.memorized(r, p),
    pret: (r, p, b, now) => game.setReady(r, p, b.expected, b.value, now),
    ranger: (r, p, b) => game.arrange(r, p, b.order),
    retourner: (r, p, b, now) => game.flip(r, p, b.expected, now),
    regarder: (r, p, b, now) => game.peek(r, p, b.slots, now),
    cacher: (r, p) => game.hidePeek(r, p),
    montrer: (r, p, b, now) => game.reveal(r, p, b.slots, now),
    recacher: (r, p, b, now) => game.hideReveal(r, p, b.target, now),
    suite: (r, p, b, now) => {
      // `phase` évite qu'un double appui saute la récitation.
      if (b.phase !== r.phase) throw new GameError('C’est déjà fait.', 'perime');
      game.advance(r, p, now);
    },
    reciter: (r, p, b) => game.recite(r, p, b.slot),
    salon: (r, p) => game.backToLobby(r, p),
    avatar: (r, p, b) => game.setAvatar(r, p, { animal: b.animal, color: b.color }),
    reagir: (r, p, b, now) => {
      relay(r, 'reaction', game.react(r, p, b.reaction, now));
      return 'sans-changement';
    },
    hote: (r, p, b, now) => game.claimHost(r, p, now),
    exclure: (r, p, b) => {
      game.kick(r, p, b.target);
      disconnect(b.target, 'L’hôte t’a retiré de la partie.');
    },
    quitter: (r, p) => {
      game.leave(r, p);
      disconnect(p, 'Tu as quitté la partie.');
      if (!r.players.length) rooms.delete(r.code);
    },
    present: () => 'sans-changement',
  };

  function action(body) {
    const { room, player } = authenticate(body.code, body.token);
    if (!Object.hasOwn(ACTIONS, body.type)) throw new GameError('Action inconnue.');
    const result = ACTIONS[body.type](room, player.id, body, clock());
    // Dernier joueur prêt, ou joueur parti : la carte suivante peut se retourner.
    const flipped = game.autoFlip(room, clock());
    if (result !== 'sans-changement' || flipped) broadcast(room);
    const stillThere = game.findPlayer(room, player.id);
    return { state: stillThere ? game.view(room, player.id, clock()) : null };
  }

  function openStream(req, res, url) {
    const { room, player } = authenticate(url.searchParams.get('code'), url.searchParams.get('token'));
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');

    let set = streams.get(player.id);
    if (!set) streams.set(player.id, (set = new Set()));
    set.add(res);
    // Quelques onglets au plus par joueur.
    if (set.size > 4) {
      const oldest = set.values().next().value;
      set.delete(oldest);
      oldest.end();
    }
    player.online = true;
    broadcast(room);

    const heartbeat = setInterval(() => send(res, 'ping', {}), pingMs);
    heartbeat.unref();

    res.on('close', () => {
      clearInterval(heartbeat);
      set.delete(res);
      // Rien à faire si d'autres onglets restent ouverts, ou si la place a changé.
      if (set.size || streams.get(player.id) !== set) return;
      streams.delete(player.id);
      if (rooms.get(room.code) !== room || !game.findPlayer(room, player.id)) return;
      player.online = false;
      player.offlineSince = clock();
      game.autoFlip(room, clock());
      broadcast(room);
      if (room.hostId === player.id) {
        later(LIMITS.claimHostAfterMs + 100, () => {
          if (rooms.get(room.code) === room && !player.online) broadcast(room);
        });
      }
    });
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
        req.resume();
        reject(new GameError('Requête invalide.'));
        return;
      }
      let size = 0;
      const chunks = [];
      req.on('data', chunk => {
        size += chunk.length;
        if (size > 2048) {
          reject(new GameError('Requête trop grande.'));
          req.destroy();
        } else chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('forme');
          resolve(body);
        } catch {
          reject(new GameError('Requête invalide.'));
        }
      });
      req.on('error', reject);
    });
  }

  function json(res, status, data) {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data));
  }

  const STATUS = { inconnue: 404, session: 401 };

  async function handle(req, res) {
    try {
      let url;
      try { url = new URL(req.url, 'http://localhost'); }
      catch { throw new GameError('Adresse invalide.'); }
      if (req.method === 'POST') {
        const handler = { '/api/creer': create, '/api/rejoindre': join, '/api/action': action }[url.pathname];
        if (!handler) { req.resume(); return json(res, 404, { error: 'Introuvable.' }); }
        return json(res, 200, handler(await readJson(req)));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return json(res, 405, { error: 'Méthode refusée.' });
      }
      if (url.pathname === '/api/flux') return openStream(req, res, url);
      if (url.pathname === '/api/etat') {
        const { room, player } = authenticate(url.searchParams.get('code'), url.searchParams.get('token'));
        return json(res, 200, { state: game.view(room, player.id, clock()) });
      }
      if (url.pathname === '/sante') return json(res, 200, { ok: true });

      const file = staticFiles.get(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!file) return json(res, 404, { error: 'Introuvable.' });
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': file.type,
        'Content-Length': file.body.length,
        'Cache-Control': file.longCache ? 'public, max-age=604800' : 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : file.body);
    } catch (error) {
      if (error instanceof GameError) {
        return json(res, STATUS[error.code] || 400, { error: error.message, code: error.code });
      }
      console.error(error);
      json(res, 500, { error: 'Le serveur a rencontré un problème.' });
    }
  }

  const server = http.createServer(handle);
  const sweeper = setInterval(sweep, 10 * 60 * 1000);
  sweeper.unref();

  server.on('close', () => {
    clearInterval(sweeper);
    for (const t of timers) clearTimeout(t);
  });

  /** Arrêt propre : les flux SSE resteraient sinon ouverts indéfiniment. */
  server.shutdown = () => new Promise(resolve => {
    server.close(() => resolve());
    for (const set of streams.values()) for (const res of set) res.end();
    server.closeAllConnections();
  });
  server.sweep = sweep;
  server.rooms = rooms;
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`La Pyramide est prête : http://localhost:${port}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.shutdown().then(() => process.exit(0)));
  }
}

module.exports = { createServer };
