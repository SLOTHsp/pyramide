# La Pyramide

Le jeu de cartes de la pyramide, à jouer entre amis, chacun sur son téléphone.

## Mettre le jeu en ligne (gratuit, une seule fois)

Il faut un compte GitHub (pour déposer les fichiers) et un compte Render (pour les faire tourner).
C'est plus simple depuis un ordinateur. Les noms des boutons peuvent changer légèrement.

### 1. Déposer les fichiers sur GitHub

1. Décompresse `pyramide.zip`.
2. Sur https://github.com, crée un compte, puis **New repository**. Nom : `pyramide`. Valide avec **Create repository**.
3. Clique sur le lien **uploading an existing file**.
4. Ouvre le dossier `pyramide` et glisse **tout son contenu** dans la page (`server.js`, `package.json`, `README.md`, et les dossiers `public`, `src`, `test`).
5. Clique sur **Commit changes**.

`server.js` et `package.json` doivent apparaître directement à la racine du dépôt.

### 2. Lancer le jeu sur Render

1. Sur https://render.com, inscris-toi avec ton compte GitHub.
2. **New** puis **Web Service**, et choisis le dépôt `pyramide`.
3. Réglages :
   - Language : **Node**
   - Build Command : `npm install`
   - Start Command : `npm start`
   - Instance Type : **Free**
4. **Deploy Web Service**. Après quelques minutes, Render affiche une adresse en `https://….onrender.com`.

C'est le lien à envoyer à tes amis.

### Limites de l'hébergement gratuit

- Sans activité pendant 15 minutes, le serveur s'endort. La première ouverture suivante prend environ une minute : ouvre le lien un peu avant la soirée.
- Les parties sont gardées en mémoire. Si le serveur redémarre (endormissement, mise à jour), les parties en cours sont perdues.
- Pendant une partie, garde au moins un téléphone avec le jeu affiché (l'écran reste allumé si le navigateur le permet).

## Jouer

1. Une personne entre son prénom et touche **Créer une partie** : elle devient l'hôte.
2. Elle touche **Envoyer le lien aux amis**. Chacun entre son prénom et rejoint (2 à 8 joueurs).
3. Chacun peut choisir son avatar avec le bouton **Avatar**, à côté de son prénom. L'hôte choisit les étages et le nombre de paquets (1 à 4), active ou non la récitation, puis distribue.
4. Chacun regarde ses 4 cartes, rangées du 2 à l'As. Pour changer l'ordre, touche deux cartes : elles s'échangent. Mémorise leur place, puis touche **J'ai mémorisé** (l'ordre est alors fixé).
5. L'hôte retourne la première carte. « Je l'ai », « bluff » et les gorgées se disent à voix haute.
6. Après un « bluff » : touche la ou les cartes, puis **Montrer à tous**. Tout le monde les voit pendant 10 secondes, puis elles se recachent toutes seules (le propriétaire ou l'hôte peut les recacher dès 4 secondes). Elles restent dans ta main, à la même place. Montrer des cartes remet tous les « Prêt » à zéro.
7. Quand la discussion est finie, **chacun touche « Prêt »** : la carte suivante se retourne dès que le dernier joueur connecté est prêt, et les téléphones vibrent. On peut annuler son « Prêt », et l'hôte garde **Passer sans attendre** si quelqu'un traîne.
8. **Regarder** une de ses cartes coûte 1 gorgée par carte, et tout le monde est prévenu.
9. À la fin, chacun annonce ses cartes puis les retourne.

| Joueurs | 2 à 4 | 5 et 6 | 7 | 8 |
|---|---|---|---|---|
| Étages maximum avec 1 paquet | 8 | 7 | 6 | 5 |
| Étages maximum avec 2 paquets ou plus | 8 | 8 | 8 | 8 |

Avec plusieurs paquets, une même carte peut sortir plusieurs fois, et un joueur peut avoir deux cartes identiques.

## Bon à savoir

- La vibration marche sur la plupart des téléphones Android. Les iPhone ne la permettent pas : à la place, l'écran fait un bref éclair doré à chaque carte retournée.
- Les joueurs sont affichés au bord de la table : un anneau doré et une coche signalent ceux qui sont prêts.
- Le bouton 😂 envoie une réaction qui s'affiche chez tout le monde. Il y a une limite de 12 réactions toutes les 10 secondes par joueur.
- Après un « bluff », l'écran compare les cartes montrées à celle de la pyramide et annonce « C'est la bonne ! » ou « Raté ! ».
- Si le téléphone est réglé sur « réduire les animations », les cartes changent sans mouvement ni confettis.
- Un joueur déconnecté n'est pas attendu pour le « Prêt » ; s'il revient, il doit le toucher à son tour.
- Page fermée ou rechargée : rouvre le lien, tu retrouves ta place.
- Changement de téléphone ou de navigateur : rejoins avec le même prénom et le même code, après quelques secondes. Toute personne ayant le code peut faire de même avec le prénom d'un joueur déconnecté ; les autres en sont informés.
- Hôte déconnecté depuis 20 secondes : un autre joueur peut prendre sa place.
- Le jeu fait boire : à consommer avec modération, et chacun peut remplacer les gorgées par des points.

## Pour modifier le jeu

Il faut Node 20 ou plus récent.

    npm start     # http://localhost:3000
    npm test      # tests automatiques

- `src/game.js` : les règles
- `server.js` : le serveur web
- `public/app.js` : l'écran du jeu ; `public/effets.js` : les animations ; `public/cartes/` : les cartes

Police Nunito sous licence OFL (`public/fonts/LICENCE-Nunito.txt`).
