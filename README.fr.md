<img src="apps/web/src/assets/cryptotracer.webp" align="right" width="64" height="64" alt="" />

# GEN CryptoTracer v1.1.0

[Read in English](README.md) · **Français**

GEN CryptoTracer est une application libre et gratuite pour **visualiser les transferts entre adresses publiques**. Cliquez sur un lien de la carte pour retrouver la transaction, son montant et les éléments qui la justifient. L’application fonctionne sur votre ordinateur et y enregistre vos projets et vos notes.

[**Télécharger le ZIP**](https://github.com/ogen-technologies/gen-cryptotracer/archive/refs/heads/main.zip) · [Installer et démarrer](#démarrage-rapide) · [Essayer la démo](#essayer-la-démo) · [Première enquête](#première-enquête) · [Réseaux couverts](#réseaux-couverts)

![Démo en vue Plan. Les flèches représentent les transferts autour de l’adresse racine.](docs/images/demo-fr.png)

## Démarrage rapide

1. **Téléchargez et décompressez** le ZIP ci-dessus ou choisissez **Code → Download ZIP** sur la [page du projet](https://github.com/ogen-technologies/gen-cryptotracer). Ouvrez le dossier extrait `gen-cryptotracer-main`. Double-cliquez sur `START.html` pour accéder au guide illustré avec les commandes à copier, ou suivez les étapes ci-dessous.
2. **Installez et démarrez [Docker avec Compose](https://docs.docker.com/compose/install/)** 2.24 ou plus récent. Docker Desktop inclut Compose. Sous Linux, Docker Engine avec le module Compose convient aussi. Docker s’occupe de Node.js et de PostgreSQL.
3. **Démarrez l’application** depuis le dossier contenant `compose.yaml`. Suivez les instructions de votre système. Le premier lancement nécessite une connexion Internet et peut prendre plusieurs minutes.

Vous utilisez déjà CryptoTracer avec Docker ? [Mettez à jour votre installation](docs/guide.fr.md#mettre-à-jour-une-installation-existante) pour charger la nouvelle version et retrouver vos projets.

### macOS et Linux

Sur Mac, tapez `cd` suivi d’un espace dans Terminal, glissez le dossier décompressé dans la fenêtre et appuyez sur Entrée. Sous Linux, faites un clic droit dans le dossier puis choisissez **Ouvrir dans un terminal**. Exécutez ensuite cette commande.

```sh
sh ./cryptotracer.sh start
```

### Windows

Dans l’Explorateur de fichiers, ouvrez le dossier extrait, tapez `powershell` dans la barre d’adresse, puis appuyez sur Entrée. Pour la première installation, lancez la commande de construction et attendez la fin de son exécution. La deuxième commande démarre l’application.

```powershell
docker compose -p gen-cryptotracer build console
docker compose -p gen-cryptotracer up -d --wait --no-build --no-recreate
```

### Ouvrir et arrêter l’application

Une fois les services démarrés, saisissez `http://127.0.0.1:18473/` dans votre navigateur ou cliquez sur **Ouvrir CryptoTracer** dans `START.html`. Cette adresse fonctionne uniquement sur l’ordinateur qui exécute l’application. La première bibliothèque est vide et l’accueil indique **Base active · PostgreSQL**.

| Action | macOS et Linux | Windows PowerShell |
| --- | --- | --- |
| Vérifier les quatre services | `sh ./cryptotracer.sh status` | `docker compose -p gen-cryptotracer ps -a` |
| Tout arrêter et garder les données | `sh ./cryptotracer.sh stop` | `docker compose -p gen-cryptotracer stop` |
| Relancer après un arrêt | `sh ./cryptotracer.sh start` | `docker compose -p gen-cryptotracer start` |

Fermer l’onglet laisse la collecte en marche. Si npm et un interpréteur `sh` sont installés, `npm start` et `npm stop` pilotent aussi Docker par défaut. Avec `DATABASE_URL` ou `TRACER_SQLITE` explicite, `npm start` utilise le [mode local](#lancer-depuis-les-sources).

**Un projet semble avoir disparu ?** Dans **Ouvrir un projet**, vérifiez la base active. La console Docker utilise PostgreSQL. Le mode local avec Node.js utilise par défaut une bibliothèque SQLite distincte. Relancez le mode d’origine et conservez les volumes Docker. [Retrouver un projet](docs/guide.fr.md#retrouver-un-projet) · [Sauvegarder et restaurer](docs/guide.fr.md#sauvegarder-et-reprendre-le-travail)

## Essayer la démo

Après le démarrage, choisissez **Explorer la démo** depuis l’accueil ou dans **Ouvrir un projet**. Un nouvel onglet affiche une carte en lecture seule avec 43 points et 49 relations fictives. Sélectionnez le point central puis **Inspection → Actifs**. Vous devriez voir **0,25 ETH**. Fermez l’onglet pour revenir à vos projets. La démo ne crée aucun projet et ne lance aucune collecte réelle.

**Démo autonome** — Le fichier `demo.html` est généré lors de la construction. Il est donc absent du ZIP des sources GitHub. Si vous en avez déjà une copie, ouvrez-la hors ligne sans installation. Pour le créer à partir du ZIP sans démarrer Docker, installez [Node.js](https://nodejs.org/fr/download) 24.14 ou plus récent et exécutez ces commandes dans le dossier extrait.

```sh
npm ci
npm run build:reader
```

Ouvrez ensuite `dist/web/demo.html` dans votre navigateur.

## Première enquête

Une collecte réelle interroge des services externes avec les identifiants publics explorés. L’exemple Bitcoin fonctionne avec la source publique par défaut. Certains fournisseurs imposent des quotas ou facturent leurs services. **Ne saisissez jamais une clé privée ni une phrase de récupération.**

1. Cliquez sur **Créer un projet**, donnez-lui un nom puis validez avec **Créer le projet**.
2. Choisissez **Ajouter un nœud principal → Utiliser l’exemple Bitcoin**. Le mode **Manuel** et la profondeur **1** limitent le premier parcours aux voisins directs. Cliquez sur **Tracer**, puis choisissez **Bitcoin · Transaction**.
3. Cliquez sur un lien sortant, puis sur son événement. Cette transaction a deux sorties de **10 BTC** et **40 BTC**, confirmées dans le **bloc 170**. Comparez l’index de sortie et le montant avec le registre public. [Voir la transaction sur mempool.space](https://mempool.space/tx/f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16)
4. Pour poursuivre, sélectionnez un participant puis **Étendre depuis ce nœud**. Pour ajouter un autre point de départ avec ses propres réglages, ouvrez **Nœuds principaux**. **Exploration → Couverture** indique les branches parcourues et les preuves manquantes.

Pour étudier une autre adresse publique, collez-la à la place de l’exemple. En mode **Automatique**, le collecteur suit les branches découvertes sans limite de profondeur par défaut. Utilisez **Réglages de collecte** pour fixer des limites. En cas d’attente, consultez **Exploration** pour vérifier le collecteur et **Outils → Sources** pour vérifier les fournisseurs.

## Outils d’investigation

| Question | Où regarder |
| --- | --- |
| Qui a interagi avec ce portefeuille ? | En **Plan** (2D) ou en **Orbite** (3D), sélectionnez le nœud puis **Voisins**. Dans **Types de liens**, choisissez **Transactions et appels** pour voir les opérations enregistrées ou **Relations** pour suivre les liens de découverte et de participation. Chaque lien visible donne accès à ses preuves. |
| Comment lire une carte dense ? | Dans **Types de liens → Densité de la carte**, **Auto** rassemble les nœuds proches. Survolez un anneau pour repérer les voisins directs. Zoomez pour déployer les nœuds et séparer leurs liens. Le bouton **# Effectifs** à côté de **Libellés** affiche les nombres en Orbite et dans les deux vues du Plan. **Essentiels** conserve les liaisons prioritaires. **Complet** montre tous les liens et nœuds de la vue. |
| Comment retrouver une transaction ? | Appuyez sur `/`, saisissez son identifiant et ouvrez **Rechercher dans le journal** avec Ctrl + Entrée ou ⌘ + Entrée. |
| Que sait-on de cette adresse ? | **Résumé** présente les noms publics disponibles, leurs sources et les caractéristiques du contrat. **Actifs** donne les soldes datés et leur couverture. Ajoutez une étiquette recherchable avec un titre et des couleurs de texte et de fond, ou un repère de couleur. Ces annotations appartiennent au calque. |
| Quels transferts ou portefeuilles correspondent à un montant ? | Dans **Flux**, choisissez un actif et indiquez un minimum, un maximum ou un montant exact. Le filtre porte sur chaque transfert, le solde connu d’un portefeuille ou son volume observé. Le spectre atténue les liens hors plage. La période en UTC délimite les mouvements affichés. |
| Dans quel ordre les fonds ont-ils circulé ? | Rejouez la période filtrée ou choisissez **Rejouer depuis cette transaction** sur un événement. La relecture suspend la collecte en cours et la relance à la fin. |
| Quels paiements ont pu financer un transfert ? | Dans **Scénarios**, remontez tout ou partie d’un montant depuis l’émetteur, ou suivez sa répartition en aval. Comparez les fractionnements, les regroupements et la part inexpliquée. Chaque hypothèse renvoie à ses reçus. |
| Comment actualiser une branche ? | Le mode **Automatique** suit les branches découvertes dans les limites du point. En **Manuel**, vous choisissez les nœuds à étendre. Vous pouvez réexplorer un nœud avec ses voisins connus ou activer une surveillance périodique de la branche. |
| Comment suivre plusieurs pistes ? | Ajoutez leurs identifiants dans **Nœuds principaux**. La carte réunit leurs preuves. Cochez les points à suspendre ou à reprendre ensemble. **Organiser** permet de déplacer plusieurs nœuds et de conserver leur position en Plan et en Orbite. |
| Comment transmettre les résultats ? | Choisissez les dossiers à exporter ou **Carte entière**. L’aperçu réunit découvertes, entités annotées et preuves des scénarios. HTML/ZIP, `.ctbackup`, JSON et CSV reprennent ce périmètre. Les annotations privées sont facultatives. |

Pour un **paiement de 500 TRX de A vers B**, un crédit antérieur de **300 TRX** venant de C et un autre de **200 TRX** venant de D pourraient expliquer comment A l’a financé. Dépliez C pour examiner les paiements à l’origine de ses 300 TRX. D’autres reçus peuvent étayer une autre hypothèse. Vous pouvez comparer les mouvements observés, les montants attribués et la part encore inexpliquée. [Reconstituer un montant](docs/guide.fr.md#reconstituer-un-montant)

## Réseaux couverts

| Réseau | Sources et limites |
| --- | --- |
| Bitcoin | Esplora fournit l’historique confirmé des adresses et des scripts, les entrées et sorties UTXO et les soldes confirmés des adresses. |
| Ethereum | Blockscout et le RPC donnent accès à l’activité indexée, aux soldes natifs et de jetons, aux NFT indexés et aux métadonnées des contrats. |
| BNB Smart Chain | L’historique et l’inventaire indexés nécessitent une source compatible NodeReal. Un RPC standard peut lire le solde BNB et vérifier les contrats de jetons déjà observés pour le portefeuille. |
| Ethereum Classic | Blockscout et le RPC fournissent l’historique indexé, les soldes et les informations sur les contrats. |
| TRON | TronGrid et un nœud TRON fournissent l’activité confirmée, les noms de compte, les contrats et les avoirs TRX, TRC-10 et TRC-20 couverts. Le collecteur consulte les noms publics TRONSCAN à l’ouverture de la fiche d’une adresse ou d’un contrat. |
| Solana | Transactions finalisées et comptes de jetons SPL Token et Token-2022 ordinaires. Le RPC standard recense les comptes ouverts. Un compte clôturé peut laisser une lacune dans l’historique d’un portefeuille. |

Le collecteur peut vérifier les passages Wormhole WTT entre Ethereum, BNB Smart Chain et Solana, et Circle CCTP V2 entre Ethereum et Solana. Chaque passage exige des preuves sur les deux chaînes. **Sources** détaille les capacités des fournisseurs et **Couverture** indique les lacunes du point d’enquête. [Réseaux et sources](docs/guide.fr.md#réseaux-et-sources)

## Lancer depuis les sources

Installez [Node.js](https://nodejs.org/fr/download) **24.14 ou plus récent** avec npm. Avec nvm, lancez `nvm install` à la racine pour utiliser la version indiquée dans [`.nvmrc`](.nvmrc), commune à Docker et à l’intégration continue. Exécutez ensuite les commandes suivantes.

```sh
npm ci
npm run dev
```

Cette commande lance l’interface Vue 3 avec Vite, l’API Fastify, le collecteur et le service de simulation. En développement, SQLite conserve les projets dans `.data/projects.sqlite` par défaut. Une fois Vite démarré, ouvrez l’adresse indiquée dans le terminal, généralement `http://127.0.0.1:5173/`.

La dépendance gen-vue est incluse dans le dépôt. La commande `npm test` construit l’application et le lecteur hors ligne, puis lance les tests. [Préparer les tests](docs/guide.fr.md#développer-et-vérifier)

Pour utiliser la version compilée hors Docker, lancez `npm run build` puis `npm run start:local`. Après le démarrage, ouvrez `http://127.0.0.1:4173/`. La console, le collecteur et le simulateur partagent la base configurée. La bibliothèque SQLite locale est indépendante de celle de Docker.

Hors Docker, appuyez sur **Ctrl+C** dans le terminal de lancement pour arrêter ensemble tous les processus démarrés par `npm run dev`, `npm run start:local` ou `npm start` avec une base explicite.

## Documentation et contributions

| Ressource | Contenu |
| --- | --- |
| [Guide d’investigation](docs/guide.fr.md) | Carte, preuves, relecture, surveillance des branches et reconstitution de montants. |
| [Stockage et retrait de branches](docs/guide.fr.md#stockage-et-retrait-de-branches) | Quotas, nettoyage et libération d’espace. |
| [Sauvegardes et partage](docs/guide.fr.md#transmettre-un-dossier-hors-ligne) | Lecteur hors ligne, sélection de calques et reprise du travail. |
| [Architecture](docs/architecture.md) et [guide de contribution](CONTRIBUTING.md) | Modèle de données, services, tests et propositions de modification (en anglais). |

La page [GitHub Issues](https://github.com/ogen-technologies/gen-cryptotracer/issues) accueille les signalements de bugs et les propositions. Pour un signalement sensible ou une question de conduite, consultez les règles du projet. [Politique de sécurité](SECURITY.md) · [Code de conduite](CODE_OF_CONDUCT.md)

GEN CryptoTracer est distribué sous la licence publique générale GNU version 3 uniquement (`GPL-3.0-only`). Les composants embarqués conservent leurs licences respectives. [Licence](LICENSE) · [Mentions des dépendances](THIRD_PARTY_NOTICES.md)
