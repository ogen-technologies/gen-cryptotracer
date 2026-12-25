<img src="../apps/web/src/assets/cryptotracer.webp" align="right" width="64" height="64" alt="" />

# GEN CryptoTracer · Guide en français

[Présentation et démarrage rapide](../README.fr.md) · [Investigation guide in English](investigations.md)

Un projet réunit plusieurs points d’enquête sur une carte commune. Chaque point part d’une adresse, d’une clé publique prise en charge ou d’une transaction, puis suit les contreparties entrantes ou sortantes. Vous pouvez superposer les découvertes de plusieurs points et ouvrir le reçu qui justifie un mouvement.

La console et le lecteur hors ligne suivent la langue du navigateur. Le sélecteur du bandeau permet de choisir **Français** ou **English** à tout moment. La capture ci-dessous illustre une carte de transactions synthétiques.

[Premier traçage](#faire-une-première-enquête) · [Lire la carte](#lire-la-carte) · [Examiner un nœud](#examiner-un-nœud-et-ses-preuves) · [Exporter un dossier](#transmettre-un-dossier-hors-ligne) · [Réseaux et sources](#réseaux-et-sources)

![Carte interactive du dossier synthétique Circulations multichaînes, avec 43 nœuds et 49 relations](images/atlas-fr.png)

## Démarrer avec Docker

[Téléchargez les sources sur GitHub](https://github.com/ogen-technologies/gen-cryptotracer/archive/refs/heads/main.zip), extrayez le ZIP et ouvrez `START.html` dans le dossier `gen-cryptotracer-main`. Le guide contient les commandes à copier pour Windows, macOS et Linux. Vous pouvez aussi suivre le [démarrage rapide](../README.fr.md#démarrage-rapide).

Démarrez [Docker avec Compose](https://docs.docker.com/compose/install/) 2.24 ou plus récent. Sur macOS ou Linux, ouvrez un terminal dans le dossier contenant `compose.yaml` et exécutez la commande suivante. Sous Windows, suivez les [étapes PowerShell](../README.fr.md#windows).

```sh
sh ./cryptotracer.sh start
```

Attendez le démarrage des quatre services avant d’ouvrir `http://127.0.0.1:18473/` dans votre navigateur. Si vous avez choisi un autre port, utilisez l’adresse indiquée dans le terminal. La première bibliothèque est vide.

- **Découvrir la carte** avec **Explorer la démo** depuis l’accueil ou le sélecteur de projets. La démo utilise des données fictives et ne crée aucun projet. Fermez son onglet pour revenir à la console. Vous pouvez aussi [générer le fichier autonome](../README.fr.md#essayer-la-démo) à partir des sources.
- **Lancer une enquête** avec **Créer un projet**, puis **Ajouter un nœud principal**. Les services interrogés reçoivent les identifiants publics des branches explorées. Ne saisissez jamais une clé privée ni une phrase de récupération.

### Gérer les services

Sur macOS ou Linux, lancez `sh ./cryptotracer.sh` sans argument pour ouvrir le menu. Sur Windows, utilisez les [commandes de gestion PowerShell](../README.fr.md#ouvrir-et-arrêter-lapplication).

| Action | Commande depuis le dossier du projet |
| --- | --- |
| Vérifier l’état des services et le port de la console | `sh ./cryptotracer.sh status` |
| Démarrer en laissant le simulateur arrêté | `sh ./cryptotracer.sh start --no-simulation` |
| Arrêter les quatre services en conservant les projets et les exports | `sh ./cryptotracer.sh stop` |
| Relancer les quatre services | `sh ./cryptotracer.sh start` |
| Consulter les derniers messages du collecteur et du simulateur | `docker compose logs --tail=100 collecte simulation` |
| Mettre en pause toutes les explorations en gardant la console accessible | `docker compose exec -T console npm run exploration:pause` |

La collecte se poursuit quand vous fermez l’onglet. La commande de pause affiche le nombre de points suspendus. Dans l’application, choisissez **Reprendre** pour continuer depuis le dernier curseur enregistré.

Pour changer le port, configurer un fournisseur ou ajouter une clé, copiez [`.env.example`](../.env.example) vers `.env` et modifiez les valeurs utiles, dont `TRACER_WEB_PORT` pour le port. Gardez ce fichier privé. Appliquez la mise à jour décrite ci-dessous.

### Mettre à jour une installation existante

1. [Sauvegardez vos projets](#sauvegarder-et-reprendre-le-travail). Conservez les fichiers `.ctbackup` à l’extérieur du dossier de l’application. Reprenez vos réglages `.env` dans le nouveau dossier, sur le même ordinateur et avec le même moteur Docker.
2. Sur macOS ou Linux, exécutez `sh ./cryptotracer.sh update`. Cette commande reconstruit l’image et laisse les services précédemment arrêtés à l’arrêt. Pour les démarrer tous, lancez ensuite `sh ./cryptotracer.sh start`.
3. Sur Windows, pour une installation standard avec le volume `gen-cryptotracer_atlas-v3`, exécutez les deux commandes ci-dessous dans PowerShell. La seconde applique les changements et démarre les quatre services.

```powershell
docker compose -p gen-cryptotracer build console
docker compose -p gen-cryptotracer up -d --wait --no-build
```

**Anciennes installations** — Si vos données sont dans `gen-cryptotracer_dossiers`, le passage au stockage Atlas crée une bibliothèque distincte. Sauvegardez les dossiers dans l’ancienne version avant la mise à jour et gardez les anciens volumes. [Détails sur les volumes](operations.md#docker-resource-limits)

### Retrouver un projet

Cliquez sur le nom du projet dans le bandeau pour ouvrir la bibliothèque. **Base active** indique le moteur connecté. La console Docker écoute par défaut sur le port 18473 et utilise PostgreSQL dans le volume `gen-cryptotracer_atlas-v3`. Le lancement local avec Node.js utilise par défaut SQLite et le fichier `.data/projects.sqlite` du dossier depuis lequel vous avez démarré. Si la liste est vide, vérifiez l’adresse de la console, le moteur et le dossier de lancement avant de créer une autre enquête.

Si vous changez d’ordinateur ou de mode de lancement, créez une [sauvegarde](#sauvegarder-et-reprendre-le-travail) et conservez-la dans un endroit privé. Ouvrez **Ouvrir un projet → Restaurer une sauvegarde** sur l’autre installation.

## Carte du projet, nœuds principaux et dossiers

**Créer un projet** ouvre sa carte vide. **Ajouter un nœud principal** démarre une collecte à partir d’une adresse, d’un contrat ou d’une transaction. Sur une fiche existante, **Définir comme nœud principal** réutilise le nœud et les preuves déjà connues. Dans **Nœuds principaux**, choisissez les collectes à suspendre, reprendre ou réexplorer.

Dans **Dossiers d’enquête**, créez et nommez un dossier, choisissez-le comme destination et cochez les nœuds principaux à y référencer. Un nœud peut figurer dans plusieurs dossiers. Chaque dossier possède ses notes, repères, étiquettes et scénarios. La première annotation ou reconstitution propose de créer un dossier si le projet est vide. La visibilité des annotations se règle par dossier.

La carte, la chronologie, les fiches et les flux lisent les preuves du projet. Deux collectes qui découvrent le même transfert contribuent chacune à sa provenance et son montant est compté une seule fois. La carte et ses positions en Plan et en Orbite restent accessibles après le retrait de tous les dossiers et de tous les nœuds principaux.

## Faire une première enquête

1. Créez ou ouvrez un projet, puis choisissez **Ajouter un nœud principal → Utiliser l’exemple Bitcoin**. Le formulaire sélectionne **Manuel → Explorer depuis cet identifiant** avec une profondeur de **1** pour lire la racine et ses voisins directs.
2. Vérifiez l’identifiant Bitcoin `f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16`, puis choisissez **Tracer** et **Bitcoin · Transaction**. Le bloc 170 contient ses deux sorties de 10 et 40 BTC. [Vérifier cette transaction](https://mempool.space/tx/f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16)
3. Sélectionner un nœud de la carte ou de la table. L’inspecteur présente les contreparties, les montants par actif et le chemin depuis la racine. Dans **Filtres**, **Filiation** isole l’arbre de découverte. **Liens directs** montre les contreparties du nœud sélectionné.
4. Cliquer sur un lien pour lire le bilan des deux points, puis choisir un événement sous **Preuves des événements**. Le **Journal** donne également accès aux preuves. **Suivre la chronologie** présente les événements compatibles en amont et en aval. Le filtre de la carte et les filtres du journal modifient uniquement l’affichage.
5. Ouvrez **Exploration → Couverture** pour lire les blocs de référence, les branches arrêtées et les lacunes. Pour poursuivre en mode manuel, ouvrez la fiche d’un participant et choisissez **Étendre depuis ce nœud**.

### Choisir le mode et les points de départ

Ouvrir **Nœuds principaux** depuis le bandeau, puis utiliser le crayon du point à renommer. Cette action est disponible pendant la collecte. Le nom du projet se modifie depuis la liste **Projets**.

En **Automatique**, le collecteur suit les branches découvertes. Au sein de chaque actif, il privilégie le plus grand transfert individuel observé pour un voisin. Les actifs alternent et les travaux les plus anciens conservent régulièrement un tour.

En **Manuel**, le dossier explore un niveau par défaut. Il lit la racine et enregistre ses voisins directs. Avant de lancer le traçage, choisissez **Ajouter seulement** ou une autre profondeur si nécessaire. Dans chaque fiche, **Étendre depuis ce nœud** permet de choisir une profondeur supplémentaire. Les limites du dossier et les adresses d’arrêt s’appliquent à chaque extension.

Dans **Nœuds principaux**, ouvrez **Détails de collecte** sur le point voulu. Dans **Exploration → Suivi**, choisissez **Automatique** ou **Manuel**. Le changement concerne uniquement le point affiché dans le panneau. Le message **Mode enregistré** confirme la sauvegarde du choix. Vous pouvez continuer à naviguer ou piloter les autres points pendant cette opération. Si vous aviez suspendu ce point, **Automatique · En pause** s’affiche. Cliquez sur **Reprendre** pour lancer les lectures.

Les branches choisies et leur profondeur sont conservées lors des changements de mode. **Branches** permet d’ajouter une adresse ou une transaction. **Ajouter seulement** place un point indépendant. **Ajouter et explorer** programme aussi sa collecte. Le passage en manuel laisse les lectures actives terminer leurs pages et leurs reçus. Une pause explicite conserve les travaux pour la reprise. En attente de votre choix, le temps de collecte est arrêté.

Dans **Chemin documenté**, choisissez deux points de départ pour retrouver les relations qui les relient. Une recherche ouverte s’actualise lorsque la collecte découvre une liaison. Chaque étape ouvre sa preuve. Les points isolés restent visibles. Pour reconstituer la circulation de fonds, vérifiez l’ordre des opérations et les montants dans les reçus.

Sélectionnez une adresse dans le calque actif. Dans **Actions d’enquête → Réexplorer cette branche**, choisissez **Actualiser les nouveautés**. Le collecteur vérifie le dernier bloc couvert de chaque index, relit un court intervalle de chevauchement pour les entrées tardives et reprend les lacunes connues. **Inclure les voisins déjà découverts** étend la vérification aux voisins directs. Pour une transaction, **Revérifier le reçu** permet aussi d’inclure ses participants connus. Les limites de profondeur, de dates et de stockage du point s’appliquent.

Choisissez **Relire tout l’historique** si un fournisseur a ajouté des données plus anciennes que le chevauchement. Le **Dernier bloc couvert par index** avance une fois les pages et leurs reçus vérifiés. La première lecture établit cette référence. Après une réorganisation de chaîne, les repères et surveillances restent dans le calque. Les adresses concernées figurent dans **Exploration → Branches** avec la mention **En attente de redécouverte** jusqu’à leur retour.

La **Surveillance périodique** est désactivée par défaut. Choisissez 15 minutes, 1 heure, 6 heures ou 24 heures puis **Enregistrer la surveillance**. Dans **Exploration → Branches → Sous surveillance**, vous pouvez retrouver une programmation et la désactiver. Le collecteur doit être démarré. Une pause, une limite du point ou une relecture suspend les vérifications programmées. Plusieurs demandes pour une branche en cours de réexploration sont regroupées.

Si vous augmentez la profondeur d’une transaction déjà explorée, le collecteur reprend depuis les comptes figurant sur son reçu, y compris ceux découverts sur une autre branche.

[Voir les contrôles d’exploration et un chemin documenté dans l’interface anglaise](images/exploration-controls.png)

### Utiliser l’espace de travail

La carte occupe la fenêtre dès l’ouverture du dossier. **Navigateur** ouvre les groupes à gauche. **Inspection** ouvre la fiche du point sélectionné à droite. En bas, **Journal**, **Table des nœuds** et **Chronologie** ouvrent le tiroir de données. Sur grand écran les trois panneaux peuvent rester ouverts ensemble. Faites glisser leur poignée pour les redimensionner. Au clavier, placez le focus sur la poignée et utilisez les flèches. Sur téléphone, la sélection ouvre une fiche au-dessus de la carte. La poignée et le bouton **Agrandir la fiche** donnent accès à la lecture détaillée. **Réduire la fiche** redonne de la place à la carte.

Quand l’espace manque, le panneau **Flux** se réduit à son en-tête. Rouvrez-le pour reprendre la saisie en cours. Réduisez-le pour retrouver la fiche ou le tiroir précédent. Sur un écran très court, faites défiler le contenu de **Flux** pour accéder à la relecture. **Échap** ferme le filtre en cours et ramène le focus sur sa commande. Le bouton **Détails de la vue** donne accès au résumé de la carte et à la légende des dates. En paysage, les panneaux se placent à côté de la carte quand la largeur le permet.

Le bandeau donne un accès direct au projet, aux **Dossiers d’enquête**, aux **Nœuds principaux** et à l’**Exploration**. Utilisez **Outils** pour consulter les sources, le stockage du projet ou les réglages de collecte. Le retrait du point actif y figure lorsqu’il est disponible. La recherche et **Exporter** restent accessibles sur petit écran. Pour appliquer une mise à jour à la console en cours, exécutez `sh ./cryptotracer.sh update` depuis la racine du dépôt.

### Lire la carte

La racine ivoire occupe le centre. En **Plan**, le premier échange place sa branche à gauche s’il entre dans la racine et à droite s’il en sort. À chaque découverte, le nouveau point se déploie depuis son parent. Les descendants partagent la même branche. Les flèches indiquent le sens des échanges, y compris les retours vers un nœud déjà présent. En densité **Auto**, pointez un trait pour faire ressortir sa direction. Un trait pointillé indique la participation à une transaction ou à un événement du jeton de départ.

Les nœuds principaux reliés par les observations partagent le même arbre. Les composantes indépendantes occupent des zones distinctes. Les colonnes suivent les générations et les familles restent ensemble lorsque vous dépliez un groupe.

La forme distingue les adresses (cercles), les contrats (losanges), les transactions (carrés), les scripts (triangles) et les groupes (hexagones). La couleur des points indique leur réseau. Les liens utilisent une palette distincte pour les transferts, appels, autorisations, ponts et opérations de compte. Cliquer sur une couleur filtre la carte. Le **Guide de lecture** donne la légende des réseaux présents.

En mode **Orbite**, la racine occupe le centre et chaque branche répartit ses voisins sur des sphères locales. Les emplacements suivent l’ordre de découverte. Une branche dense se déploie sur plusieurs coquilles. Glisser pour tourner autour de la racine ou de la sélection cadrée et maintenir Maj pour déplacer la carte. **Plan** aligne les branches entrantes et sortantes en deux dimensions. Le navigateur mémorise localement les deux caméras, la projection active, les groupes dépliés et la sélection pour chaque dossier, y compris après fermeture de l’onglet. La molette et le pincement zooment autour du point visé. Au clavier, les flèches parcourent les nœuds, les touches + et − zooment et Début recadre la vue.

Dans une zone dense, Orbite écarte les branches voisines au fil de la collecte. Sélectionnez un nœud sur la carte ou par la recherche, puis choisissez **Explorer la branche**. Le pivot et ses descendants directs occupent le centre. La périphérie conserve les contreparties extérieures reliées par les liens de la vue. Cliquez sur un point pour ouvrir sa fiche ou sur un lien pour examiner ses preuves. Lorsque plusieurs points se superposent, une liste permet de choisir le nœud par nom ou adresse.

La branche affiche jusqu’à 80 descendants à l’ouverture. Le bouton **+** révèle le lot suivant et **Tout afficher** déploie les autres. Ouvrez un descendant pour explorer un niveau de plus. **Retour**, **Échap** et le fil de navigation restaurent le cadrage précédent. **Vue globale** recadre l’ensemble. **Organiser** utilise les positions du dossier.

En Plan comme en Orbite, une onde vert citron signale les nœuds en cours d’exploration. Avec la réduction des animations, un cercle fixe indique cette activité.

En haut de la **Fiche du nœud**, **Prioriser cette branche** fait passer ses travaux disponibles en priorité en mode automatique. Un second clic rétablit leur ordre normal. Dans un dossier en pause, la branche attend la reprise de la collecte. Sa profondeur d’origine et les limites du dossier continuent de s’appliquer. L’étoile voisine ajoute ou retire un repère. La flèche de l’étoile ouvre une palette de 16 couleurs pour créer ou recolorer un repère. On retrouve sa couleur sur la carte et dans le Navigateur. L’anneau d’un groupe replié réunit les couleurs de ses repères.

Un hexagone indique combien de nœuds restent regroupés. Un clic sur un groupe qui émet une onde ou porte une étoile ouvre la liste de ses membres actifs ou marqués dans le **Navigateur**. Le compteur vert citron indique combien sont en cours d’exploration. Sélectionner une adresse dans cette liste la révèle et la cadre. Zoomer sur un groupe ou cliquer sur un groupe ordinaire révèle jusqu’à 80 membres sur la carte. Le navigateur indique les effectifs par réseau, type et profondeur. **Tout le groupe** déplie une catégorie. **Tout déplier** et **Tout regrouper** s’appliquent au dossier entier. Sur les grands dossiers, le dépliage progresse par étapes. Vous pouvez le suspendre puis le reprendre. Après une erreur, **Réessayer** repart de la dernière étape confirmée. Un seul retour à la vue précédente restaure le niveau de détail de départ.

Appuyez sur `/` et saisissez une adresse, un nom ou une étiquette. Choisir un nœud le révèle et centre la caméra. Au-delà des huit premières suggestions, **Voir tous les nœuds correspondants** ouvre la table filtrée. Pour un identifiant de transaction, choisissez **Rechercher dans le journal** ou appuyez sur Ctrl + Entrée (⌘ + Entrée sur Mac). En l’absence de nœud correspondant, Entrée ouvre directement le journal filtré.

En vue globale, sélectionner un nœud met en évidence son chemin vers la racine. **Chemin vers la racine** affiche les étapes individuelles de sa découverte, même lorsqu’un groupe est replié. Le panneau **Inspection** présente sa fiche, ses flux, ses notes, son chemin et ses événements avec leurs preuves. **Liens directs** montre les contreparties individuelles de la sélection, y compris celles d’un groupe replié. La minicarte permet de déplacer le cadrage en cliquant ou en glissant. **Vue globale** quitte le chemin ou le filtre courant et recadre le dossier en conservant les groupes ouverts.

### Déplacer et organiser les nœuds

Ouvrez **Organiser** sous la carte. Cliquez sur un nœud ou tracez un rectangle. Maintenez Maj pour étendre la sélection, ou activez **Ajouter ou retirer au clic**, y compris sur écran tactile. La recherche permet aussi d’ajouter un nœud visible par son nom ou son adresse.

Dans **Étendre par relation**, choisissez le sens des relations affichées et les niveaux à parcourir depuis vos points de départ. Le niveau 1 correspond aux voisins directs. Vous pouvez inclure les origines, écarter les extrémités, ou ne prendre que le dernier niveau choisi. **Sélectionner le voisinage** indique combien de nœuds seront retenus. Les groupes repliés doivent être dépliés pour sélectionner leurs membres.

Glissez la sélection, déplacez-la avec les flèches ou utilisez les commandes d’alignement et d’espacement. **Annuler** et **Rétablir** parcourent les déplacements de la session. **Placement automatique** libère les nœuds sélectionnés. **Recalculer le plan** réorganise et recadre les positions automatiques en conservant les placements manuels du projet. Les positions du Plan et de l’Orbite sont indépendantes.

En **Plan**, le sélecteur **Disposition du plan** propose **Par relations** et **Chronologique**. Les périodes UTC actives se lisent de gauche à droite. Dans une période peu chargée, les nœuds se lisent de haut en bas. Dans une période dense, la position horizontale suit l’heure au sein de chaque subdivision et les lignes rapprochent les branches de découverte. Les observations simultanées partagent une graduation, même si elles occupent plusieurs colonnes. Pointez ou sélectionnez un nœud pour lire son horodatage exact. Un groupe prend la première date observée parmi ses membres. La zone **Sans date** rassemble les nœuds sans preuve datée. Le retour à **Par relations** retrouve vos placements manuels et votre cadrage.

### Étiqueter un nœud

Dans la fiche d’un portefeuille, d’un contrat ou d’une transaction, cliquez sur **Étiqueter le nœud**. Saisissez un titre, choisissez une palette ou réglez séparément la couleur du texte et du fond. **Réutiliser une étiquette du calque** reprend le titre et les couleurs d’un autre nœud. Vérifiez l’aperçu puis cliquez sur **Enregistrer**. Cliquez sur l’étiquette enregistrée pour la modifier ou la retirer.

![Édition de l’étiquette « Réception audit » sur un portefeuille portant déjà le nom public « Kraken: Hot Wallet » dans un projet de démonstration](images/node-tag-editor.png)

En **Plan** et en **Orbite**, l’étiquette a la même priorité d’affichage qu’un nom public. Les deux peuvent apparaître côte à côte. La recherche de la carte et la table des nœuds acceptent son titre, même si le nœud se trouve dans un groupe replié. Chaque calque peut attribuer sa propre étiquette au même nœud. La carte affiche une étiquette du portefeuille. Un **+** indique le nombre d’étiquettes supplémentaires, consultables dans la fiche avec le nom de leur calque.

### Mesurer les flux entre deux points

En **Plan** et en **Orbite**, cliquez sur un lien ou ouvrez **Comparer**. Choisissez les points A et B par adresse, nom, étiquette, suggestion ou avec **Sur la carte**. Vous pouvez les permuter, les localiser et élargir la fiche. La comparaison suit les filtres appliqués à la carte. Ouvrez **Filtres de la carte** dans la fiche pour changer le type d’événement sur la carte ou accéder aux réglages de **Flux**.

En bas de la carte, la flèche à côté de **Liens** ouvre **Types de liens**. **Relations** montre la filiation de découverte, les rattachements aux groupes et les rôles des participants. **Transactions et appels** montre les opérations observées, y compris les transferts, autorisations et ponts. **Les deux** est le choix initial. Un transfert qui établit aussi la filiation apparaît dans chacune des sélections et une seule fois dans la vue combinée. Le bouton principal masque les liens ou réaffiche la dernière sélection. Le dossier mémorise ce choix pour le Plan, l’Orbite et la relecture. **Nœuds** et **Libellés** se règlent séparément.

Dans le même menu, **Densité de la carte** règle le dessin des éléments choisis.

- **Auto** regroupe les nœuds proches à l’écran et espace les flèches. Zoomez pour déployer les nœuds et leurs liens. Pour consulter la liste, cliquez sur un anneau ou sur **Parcourir les groupes visuels** sous la carte. Recherchez un membre, ouvrez sa fiche ou choisissez **Cadrer les résultats**. Dézoomez ou utilisez **Vue globale** pour retrouver la synthèse. La relecture, le choix d’un point et le placement manuel conservent les nœuds individuels.
- **Essentiels** conserve les connexions nécessaires et les échanges prioritaires sur une carte dense.
- **Complet** dessine chaque lien et chaque nœud de la vue courante. Pour examiner les membres d’un hexagone, dépliez aussi ce groupe dans le **Navigateur**.

Sur les cartes denses en **Auto**, le zoom, le déplacement et la rotation donnent la priorité aux liens proches du point visé, au chemin sélectionné, aux ponts et aux transferts majeurs. Les autres tracés reviennent automatiquement à l’arrêt selon le zoom et les filtres en cours. Les totaux et les preuves restent disponibles. Ce comportement est commun à Orbite et aux deux dispositions du Plan.

En **Auto**, les petits groupes apparaissent en bleu. Les groupes les plus nombreux ont un cœur clair et un halo turquoise. Cette échelle compare tous les groupes de la carte filtrée au zoom actuel, y compris ceux hors écran. Elle reste stable quand vous déplacez la carte et s’applique aussi aux pastilles chiffrées. Au survol, les liens directs et les voisins du groupe ressortent sur la carte. Une infobulle près de l’anneau indique le nombre exact de nœuds regroupés. Elle se met à jour quand vous zoomez, même si la souris reste immobile. Pour garder les nombres à l’écran, activez **# Effectifs** à côté de **Libellés** dans la barre du bas. Sur petit écran, cherchez l’icône **#**. La carte mémorise ce choix indépendamment des libellés et l’applique aux trois vues **Orbite**, **Plan par relations** et **Plan chronologique**.

Plusieurs liens de même nature et de même sens peuvent partager un tracé entre les mêmes repères. Dans **Flux**, ils doivent aussi appartenir à la même tranche du spectre. Les montants des paires restent distincts. Pour consulter les preuves, zoomez jusqu’à voir les deux nœuds puis sélectionnez leur lien individuel.

Pour masquer un nœud et ses liens entrants et sortants, ouvrez sa fiche et cliquez sur l’**œil** près de l’étoile. Ses voisins restent visibles. Cliquez à nouveau sur l’œil pour le réafficher.

Dans **Navigateur → Masqués**, le compteur indique combien de nœuds sont masqués dans le projet. Le raccourci **Masqués** près de **Filtres** et le bouton **Voir les masqués** dans la fiche ouvrent ce même panneau. Cliquez sur une adresse pour vérifier sa fiche ou sur **Réafficher** pour la remettre sur la carte.

Recherchez un nom, une adresse ou une transaction, ou choisissez une couche. Sur un panneau de faible hauteur, ouvrez les filtres avec la loupe. **Réafficher les résultats** agit sur les correspondances. **Tout réafficher** lève tous les masquages du projet, même si la recherche est active. Les autres filtres de la carte restent en place.

Si plusieurs nœuds principaux ont découvert la même adresse, le nœud principal choisi dans la fiche sert à classer le masquage dans cette liste. Le navigateur mémorise ce choix par projet pour les trois vues. Dans le lecteur hors ligne, il dure le temps de la session. La collecte, le journal, les preuves et les exports restent inchangés.

Le compteur de nœuds inclut les membres des groupes visuels. Le nombre à côté de l’hexagone indique combien de groupes restent repliés. Lorsque le compteur indique deux nombres de liens, le premier indique les liens retenus et le second les liens disponibles. Le total inclut les liens réunis sur un même tracé et les liens internes aux groupes. Survolez ce total pour connaître le nombre de tracés au zoom actuel. Les groupes visuels réunissent des nœuds déjà chargés et varient avec le zoom. Seuls les hexagones nécessitent de charger des membres supplémentaires. La densité ne change ni les montants, ni les preuves, ni le périmètre des exports.

Les deux projections affichent en priorité les noms publics. En **Plan**, la vue d’ensemble réserve les libellés aux noms connus, aux points de départ et à la sélection. Zoomez pour révéler progressivement les adresses abrégées. Quand plusieurs noms sont rapprochés, ils se répartissent dans l’espace disponible et un trait les relie à leur nœud.

Orbite et les deux dispositions du Plan permettent de dézoomer librement à la molette, au pincement, au clavier ou avec le bouton **Zoom arrière**. En **Par relations**, le cadrage d’ensemble répartit les colonnes d’un graphe dense sur la largeur disponible entre les panneaux.

À côté du zoom, ouvrez **Espacement du plan**. Réglez séparément **Largeur** et **Hauteur** de 100 % à 10 000 % avec les curseurs ou en saisissant un pourcentage. Le plan s’étend autour du centre de la vue. Le dossier mémorise les deux valeurs pour ses dispositions par relations et chronologique. **Vue globale** recadre le plan étendu. **Réinitialiser** ramène les deux axes à 100 %.

Activer **Flux** pour comparer les liens de la vue. **Transactions** mesure le nombre de transactions distinctes entre les deux points. **Montant cumulé** additionne les montants connus dans les deux sens pour l’actif choisi. La légende affiche les bornes de la mesure. Sur cette échelle logarithmique, un lien fin en bleu vif représente une petite valeur. L’épaisseur augmente et la couleur passe par le vert vif au milieu de l’échelle jusqu’au rouge vif pour les grandes valeurs. Si toutes les valeurs mesurées sont égales, leurs liens apparaissent en vert. Un zéro documenté entre dans l’échelle. Un total inconnu ou partiel apparaît en pointillés gris. Survolez le lien pour lire la borne inférieure connue.

Choisissez d’abord **Actifs étudiés**. Cochez un ou plusieurs actifs, identifiés par réseau, contrat et, le cas échéant, numéro de jeton. **Tous les actifs** inclut aussi les événements sans actif attribué. Le périmètre s’applique aux transactions, aux preuves de la paire, au spectre, à l’histogramme et à la relecture. Une transaction contenant deux actifs retenus compte une seule fois pour la paire. **Montant cumulé** demande une seule unité de mesure parmi la sélection. Sous **Limiter la vue**, **Montant** et **Période** affinent ce périmètre. Si vous retirez l’actif d’un critère de montant, le panneau retire aussi ce critère et conserve les bornes encore applicables. L’en-tête rappelle le nombre de filtres appliqués.

Dans **Montant**, choisissez **Transferts** ou **Wallets**. Le premier mode compare les mouvements individuels. Le second permet de croiser le solde connu et le volume sur la période, chacun dans son propre actif. Une même adresse doit satisfaire tous les critères activés. **Min / max** accepte une ou deux bornes inclusives. **Montant exact** permet de saisir la valeur une seule fois. **Appliquer le filtre** actualise la carte et **Annuler** abandonne le brouillon. La coloration par montant suit par défaut l’actif des transferts filtrés. Choisissez un autre actif pour une comparaison explicite. **Suivre le filtre** rétablit le choix automatique.

| Mesure | Valeur comparée |
| --- | --- |
| Montant du transfert | Chaque transfert individuel avant le regroupement des liens. Deux transferts de 400 et 600 ne correspondent pas à une recherche de 1 000 exactement. |
| Solde connu du wallet | Dernier solde liquide relevé pour cet actif. Un zéro documenté peut correspondre. La fiche de l’adresse permet de demander un relevé si le solde est inconnu. |
| Volume observé du wallet | Somme des entrées créditées et des sorties brutes sur la période choisie. Un transfert à soi-même compte une fois. Un montant incomplet exclut ce wallet de la comparaison. |

Un contour bleu identifie les wallets qui remplissent les critères. Leurs contreparties directes sont incluses par défaut. Décochez **Inclure les contreparties directes** pour limiter les mouvements aux échanges entre deux wallets admissibles. Activez **Afficher les wallets sans mouvement** pour voir aussi les wallets admissibles isolés. La liste des preuves de la paire et la relecture suivent le filtre. Parmi les types de liens affichés, **Alléger les liens** conserve les chemins entre nœuds, les ponts, les liens du nœud sélectionné et les liens portant les cinq plus gros transferts positifs documentés par actif dans le périmètre. Un lien de groupe peut réunir plusieurs transferts. Ouvrez-le pour lire les preuves individuelles.

Ouvrir **Spectre** et déplacer une poignée à la souris ou avec les flèches du clavier. Les deux bornes sont inclusives. Les liens dans la plage gardent leur couleur. Les autres liens et leurs participants restent en gris atténué et peuvent toujours être inspectés. Sous les poignées figurent le nombre de correspondances et les valeurs mesurées. Le signe ≈ signale une valeur abrégée. Survolez la borne pour lire la valeur exacte. La relecture suit les liens retenus dans la période choisie. **Rétablir le spectre** restaure les couleurs initiales. **Verrouiller l’échelle** conserve les mêmes seuils de couleur entre deux périodes. Le panneau signale les valeurs au-delà des extrêmes. Changer de mesure ou d’actif libère le verrou et rétablit la plage complète.

Ouvrez **Période** pour voir l’activité enregistrée. Avec un seuil de volume par wallet, l’histogramme montre aussi l’historique des wallets qui remplissent ce critère dans la fenêtre choisie. Déplacez les poignées ou saisissez les bornes en UTC. Lorsque l’historique est assez long, les raccourcis de 24 heures, 7 jours et 30 jours se terminent au dernier mouvement des preuves filtrées. Les deux instants sont inclus. Les couleurs, les montants et la fiche d’une relation utilisent les mouvements de cette période. La carte masque les participants sans mouvement retenu. La croix de **Période** rétablit tout l’historique. **Effacer les deux filtres** retire simultanément les contraintes de montant et de période.

**Rejouer cette vue** anime les mouvements retenus dans leur ordre chronologique. Avec la mesure **Montant cumulé**, la lecture suit les transferts de l’actif choisi, en tenant compte de son identifiant de jeton pour un NFT. Les portefeuilles apparaissent à leur première activité visible. Une création de compte porte une mention spécifique quand sa preuve l’atteste. En rythme **Proportionnel**, les écarts de temps restent proportionnels. Le rythme **Compact** raccourcit les périodes inactives et affiche leur durée. Mettre la lecture en pause pour avancer mouvement par mouvement et ouvrir la preuve.

Pour partir d’une transaction précise, ouvrir sa preuve ou sa fiche et choisir **Rejouer depuis cette transaction**, ou utiliser le bouton de lecture sur sa ligne dans le journal. Dans **Flux**, choisir **Transaction sélectionnée** comme **Départ** utilise la sélection actuelle. Une preuve démarre au mouvement exact, même si la transaction en contient plusieurs. Un nœud de transaction démarre à son premier mouvement visible. Pour un pont, **Rejouer depuis la réception** démarre sur le réseau destinataire. La lecture se poursuit avec les mouvements suivants de la vue filtrée. **Revenir au départ** remet le lecteur en pause sur le mouvement choisi.

Le lancement d’une relecture suspend la collecte active de ce dossier avant le premier mouvement. Vous pouvez mettre le lecteur en pause ou examiner un reçu en gardant la carte fixe. La collecte reprend automatiquement quand la dernière relecture du dossier se termine ou se ferme, même si plusieurs onglets sont ouverts. Un dossier déjà en pause ou en attente conserve son état. Quittez la relecture pour retrouver la carte en direct.

Si le navigateur s’arrête brutalement, la console libère la pause environ trois minutes après le dernier signe d’activité du lecteur.

Les flèches indiquent le sens des échanges enregistrés. Deux flèches opposées sur un lien indiquent des échanges dans les deux sens. Cliquer sur le fond de la carte désélectionne les entités et ferme leur fiche. Un glisser pour naviguer conserve la sélection.

Dans **Bilan**, cliquez sur un sens, un type d’événement ou le montant d’un actif pour consulter les preuves correspondantes dans **Activité**. Pour retrouver un seul transfert parmi des centaines d’appels, cliquez sur **Transfert**. Cliquez sur une barre de l’histogramme pour limiter la liste à cet intervalle UTC ou saisissez une partie de l’identifiant d’une transaction. **Réinitialiser** rétablit toutes les preuves de la paire dans les filtres de la carte. Depuis la preuve d’un groupe, **Comparer les deux adresses** ouvre les échanges des deux participants de l’événement. Pour un vote TRON, la preuve indique le nombre de voix attribuées au candidat.

**Communs** recherche les contreparties qui ont échangé avec A et B, même si A et B n’ont aucun échange direct. La fiche distingue une source commune, un destinataire commun et un relais potentiel dans chaque sens. Un relais correspond à une entrée puis une sortie du même actif, sur le même réseau, à des dates strictement ordonnées. Les rapprochements se font sur l’adresse réelle de X, y compris dans un groupe replié. Pour chaque sens, la fiche montre les deux preuves séparées par le délai positif le plus court observé. Elles ne démontrent ni le trajet des fonds ni une propriété commune. Ouvrez **Comparer A ↔ X** ou **Comparer X ↔ B** pour parcourir tous les échanges de chaque côté, puis utilisez **Fiche précédente** pour revenir.

**Exporter** enregistre un fichier JSON avec les deux identifiants, les critères appliqués, la couverture, la révision, le bilan et toutes les preuves directes de la paire, y compris les détails Bitcoin disponibles. La page ouverte et les recherches dans **Activité** ne limitent pas l’export. Les exemples de **Communs** relèvent des comparaisons avec X.

La fiche indique les événements et les transactions dans chaque sens. Une transaction comportant un aller et un retour compte une fois dans le total et une fois dans chaque sens. La comparaison affiche le montant brut envoyé dans chaque sens, le crédit net reçu et la retenue établie par les preuves. La variation nette de chaque point correspond aux crédits provenant de l’autre point diminués des débits vers celui-ci. Les calculs sont distincts pour chaque actif ou identifiant NFT. Un crédit indéterminé reste signalé, notamment pour certains transferts Solana Token-2022. Une autorisation compte comme activité. Les sommes proviennent des transferts. Les décimales inconnues donnent des unités brutes. Les montants manquants sont signalés. Un groupe représente les membres encore repliés et distingue ses échanges internes. Les cumuls reflètent la période, les limites et les preuves de l’enquête.

Sur Bitcoin, la fiche rapproche les entrées et les sorties des transactions communes. Une sortie du dossier est attribuable à A lorsque le reçu complet établit que toutes les entrées proviennent de A. La fiche donne accès aux preuves des entrées et sorties. Une liaison de pont expose les références des transactions d’émission et de réception.

### Examiner un nœud et ses preuves

Sélectionner un nœud depuis la carte, la recherche, la table ou une preuve ouvre sa fiche. La table accepte une recherche par identifiant ou libellé et des filtres par réseau et type. Les flèches **Fiche précédente** et **Fiche suivante** parcourent les nœuds, bilans et preuves consultés. Le retour restitue les points, l’onglet et la position de lecture. Si les filtres de la carte ont changé, la liste reprend à la première page dans le nouveau périmètre.

- **Résumé** donne le type du nœud, son identifiant complet, sa profondeur, les dates en UTC, les volumes observés par actif et l’état de sa collecte. Une transaction peut aussi présenter son bloc, son index et la source du reçu. Une note en cours de rédaction reste disponible en parcourant les nœuds du dossier ouvert. **Enregistrer la note** la conserve en base.
- **Identité du compte** indique la source de chaque nom. À l’ouverture de la fiche d’une adresse ou d’un contrat TRON, le collecteur consulte le [nom public TRONSCAN](https://docs.tronscan.org/en/api/account/account-tag) et le nom déclaré sur la chaîne séparément. La carte et la recherche reprennent le nom public avec les autres noms comme alias. Les contrats documentés par leur émetteur gardent leur libellé de référence. **Actualiser** relance la vérification. Si la source est indisponible, la dernière observation reste datée. Les étiquettes du répertoire local sont disponibles dès la découverte du nœud.
- **Résumé** présente jusqu’à trois actifs du dernier inventaire. **Voir tout** ouvre la liste complète. **Obtenir les actifs** lance un premier relevé et **Actualiser** en demande un nouveau. Le relevé indique son heure UTC, sa couverture et les blocs ou slots fournis. Rechercher un symbole, un contrat, un mint ou un numéro de NFT pour retrouver une ligne. Les TRX disponibles et immobilisés figurent séparément. Sur BNB avec un RPC standard, le collecteur vérifie les jetons déjà observés pour cette adresse dans le dossier. Sur Solana, les index SPL et Token-2022 couvrent les comptes de jetons ordinaires. **Transferts observés dans le dossier** conserve les mouvements de la période étudiée.
- **Activité** filtre les événements par sens et type. Un événement vers soi compte une fois dans l’activité et figure dans les deux colonnes de volumes. Pour une transaction ou un jeton, les événements entre tiers figurent dans leur propre catégorie. Ouvrir une ligne permet de lire sa preuve et de consulter chacun des deux nœuds.
- **Voisins**, appelé **Participants** pour une transaction, présente les autres nœuds classés par nombre d’événements partagés. La pagination permet de tous les examiner.

**Fiche précédente** restitue la sélection, ses filtres, sa page et la position de lecture. Les brouillons de note suivent leur adresse tant que le dossier est ouvert. **Plus d’actions** regroupe l’export et le retrait d’une branche.

![Fiche mobile agrandie montrant les avoirs datés et les transferts observés du portefeuille de démonstration](images/inspection-mobile.png)

Sur Ethereum et Ethereum Classic, Blockscout peut renvoyer des étiquettes publiques, des domaines et des noms de contrats. Sur BNB Smart Chain, le collecteur vérifie qu’un domaine principal .bnb renvoie à la même adresse au même bloc. Sur Solana, il vérifie le domaine principal SNS et son détenteur à un slot finalisé. Chaque jeton conserve son propre nom. Sur Bitcoin, Esplora fournit les données d’activité et de solde. Les noms disponibles proviennent du répertoire d’adresses documentées. Une mention comme **Binance (2022)** renvoie à la publication datée de l’opérateur. [Blockscout](https://github.com/blockscout/blockscout-api-v2-swagger/blob/main/swagger.yaml) · [SPACE ID](https://github.com/Space-ID/sidjs) · [SNS](https://github.com/SolanaNameService/sns-sdk/tree/main/js-kit) · [Esplora](https://github.com/Blockstream/esplora/blob/master/API.md#addresses) · [Publication de Binance](https://www.binance.com/en/blog/community/2895840147147652626) · [Répertoire des adresses documentées](../packages/core/labels.ts)

Ouvrir **Actifs** demande le portefeuille du nœud sélectionné, y compris sur un dossier en pause. L’identité est réutilisée pendant 24 heures et les avoirs pendant 5 minutes. **Actualiser** demande un nouveau relevé. Si une source de noms devient indisponible, la fiche conserve le dernier nom observé et sa date. L’export de la fiche, la sauvegarde et le lecteur hors ligne incluent les relevés déjà consultés.

Une collecte lancée depuis un jeton avec le sens **Entrant et sortant** suit également ses transferts et autorisations entre tiers trouvés dans les reçus de la source. Les filtres unidirectionnels gardent les événements où le point de départ intervient dans le sens demandé. Les dossiers existants affichent les preuves déjà collectées.

### Transmettre un dossier hors ligne

Dans **Exporter le projet**, cochez les dossiers à transmettre. L’aperçu réunit leurs découvertes, les entités annotées et les preuves des scénarios sélectionnés. **Carte entière** inclut toutes les données cartographiques, même si le projet ne possède aucun dossier. Les notes, repères et étiquettes nécessitent un choix explicite.

Une transaction annotée emporte son reçu et ses mouvements sur le réseau concerné. Pour un pont, l’export inclut les reçus de départ et d’arrivée disponibles. Le lecteur hors ligne permet aussi d’ouvrir le reçu du bloc conservé dans un scénario, même après une réorganisation de la chaîne.

Dans **Exporter le projet**, sélectionnez le projet entier ou les points à transmettre. Cochez **Inclure mes notes privées, repères et étiquettes** si vous souhaitez les transmettre. Choisissez **Transmettre aux enquêteurs**, puis **Préparer la transmission**. La préparation continue après la fermeture de la fenêtre. Rouvrez-la pour consulter l’avancement ou télécharger le fichier et son empreinte SHA-256.

- Jusqu’à 64 Mio de base SQLite, le destinataire ouvre directement le fichier HTML.
- Au-delà, il extrait le ZIP64, ouvre **Ouvrir.html** et choisit **enquete.sqlite**. Le lecteur lit le fichier par tranches dans un worker. **manifeste.json** contient l’empreinte de la base.
- La carte s’ouvre sur la projection, les groupes, la sélection et la caméra enregistrés. Le navigateur, le journal, les fiches, les comparaisons, la chronologie et les scénarios archivés fonctionnent en lecture seule. La case de chaque ligne du journal ou de la table des nœuds permet d’exporter une sélection en JSON. Une répartition archivée peut aussi être exportée en CSV.
- Le bouton **Intégrité vérifiée** ouvre le manifeste, les blocs de référence, les sources et les lacunes. Pendant la vérification d’une grande base, l’état reste visible. Une divergence interrompt la lecture. Pour vérifier le HTML ou le ZIP reçu avec une empreinte transmise séparément, placer le fichier et son fichier `.sha256` dans le même répertoire et exécuter `sha256sum -c nom-du-fichier.sha256`.

Les deux formats embarquent le moteur SQLite WebAssembly, les polices et les workers de rendu. Ils incluent les preuves disponibles et les versions de simulation conservées à l’instant de la copie. Un calcul en cours apparaît comme partiel.

### Sauvegarder et reprendre le travail

**Exporter → Sauvegarder le travail** produit un fichier `.ctbackup` avec les dossiers sélectionnés et leurs nœuds principaux, leurs réglages, leurs curseurs de collecte et les points de reprise des simulations. Cochez **Inclure mes notes privées, repères et étiquettes** pour les joindre à une sauvegarde ou à une transmission. **Ouvrir un projet → Restaurer une sauvegarde** vérifie son intégrité et crée un projet dont les points sont en pause. Choisissez **Reprendre** pour relancer une collecte, ou **Scénarios** pour poursuivre un calcul suspendu. Les fichiers préparés dans Docker sont conservés dans le volume `exports-v3`. Hors Docker, `TRACER_EXPORT_DIR` permet de choisir leur répertoire.

### Contrôler une branche et ses reçus

Dans la barre supérieure, le bouton pause ou lecture à gauche d’**Exploration** suspend ou reprend la collecte. Cliquer sur le texte **Exploration** ouvre **Suivi**, qui affiche le mode, la cause d’attente, l’activité, les quotas et les limites du dossier. **File et processus** détaille les travaux et les prochaines tentatives. **Branches** liste les départs et les extensions choisies. **Localiser** ouvre la fiche sur la carte et **Retour à l’exploration** ramène à l’onglet précédent. Sur mobile, **Retour à la carte** ferme le panneau plein écran.

**Couverture** rassemble le périmètre historique, les blocs de référence, les branches à relancer et les reçus manquants. Pour changer le sens, les dates, les types de relations ou les actifs, choisissez **Créer un dossier avec un autre périmètre**, ajustez les filtres et confirmez la création. Le dossier d’origine conserve ses preuves.

### Retirer un nœud ou un dossier

Dans **Dossiers d’enquête**, retirer un nœud du dossier enlève la référence de ce dossier. **Supprimer le dossier** retire ses annotations et ses scénarios. La collecte continue et les preuves publiques, y compris les reçus acquis pendant une reconstitution, restent dans le projet.

Dans **Nœuds principaux**, **Retirer le statut principal** arrête la collecte dédiée. Les dossiers conservent leurs références et la carte conserve les découvertes. Dans **Stockage du projet**, l’aperçu d’une purge de branche indique les données touchées avant confirmation. Un scénario conservé garde sa version des preuves.

## Réseaux et sources

| Réseau | Collecte | Configuration |
| --- | --- | --- |
| Bitcoin | Historique Esplora par adresse ou script, entrées et sorties UTXO en satoshis. | `BTC_ESPLORA_URL` |
| Ethereum | Index d’adresses Blockscout, RPC pour blocs, reçus, événements de jetons et autorisations. | `ETH_BLOCKSCOUT_URL`, `ETH_RPC_URL` |
| BNB Smart Chain | Index d’historique NodeReal, reçus et traces EVM. L’historique des adresses demande un endpoint compatible avec `nr_getAssetTransfers`. | `NODEREAL_API_KEY` ou `BSC_RPC_URL` |
| Ethereum Classic | Blockscout et RPC compatibles EVM. La profondeur de confirmation par défaut est de 500 blocs. | `ETC_BLOCKSCOUT_URL`, `ETC_RPC_URL`, `ETC_CONFIRMATIONS` |
| TRON | Trois historiques confirmés indépendants, transactions ordinaires, jetons et opérations internes. Les reçus justifient les flux TRX, TRC-10, TRC-20 dont USDT, les appels et les opérations de compte reconnues (activation, délégation, vote). | `TRON_API_URL`, `TRON_NODE_URL`, `TRONGRID_API_KEY` |
| Solana | Transactions finalisées, instructions externes et internes, mouvements SOL, SPL et Token-2022 reconnus. | `SOL_RPC_URL`, `SOL_OWNER_HISTORY`, `SOL_TRANSACTION_VERSION` |

**ONDO** est pris en charge comme jeton ERC-20 d’Ethereum. Le réglage **Limiter au jeton ONDO** suit les événements portant l’identifiant `eth:0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3`. Les montants utilisent des entiers en unités minimales et conservent les décimales connues de l’actif. [Contrat ONDO sur Ethereum](https://eth.blockscout.com/token/0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3)

Dans **Sources**, chaque réseau indique séparément ses blocs confirmés, ses reçus et son historique d’adresses. Pour chaque service, vous pouvez consulter le fournisseur configuré, la dernière lecture réussie et l’heure de reprise après un quota. Sur BNB, le RPC public permet de vérifier un reçu connu même si l’index d’historique des adresses reste à configurer.

Les services publics peuvent limiter la cadence, l’accès aux traces ou la profondeur des archives. Un quota temporaire diffère la page concernée. Une archive ou une preuve indisponible laisse une lacune consultable. Sur Solana, le RPC standard recense les comptes de jetons encore ouverts. Un endpoint compatible avec `getTransactionsForAddress` peut étendre la recherche par propriétaire avec `SOL_OWNER_HISTORY=1`. [Historique Solana par propriétaire](https://www.helius.dev/historical-data) · [Index d’adresses BNB](https://docs.nodereal.io/reference/nr_getassettransfers) · [Historique TronGrid](https://developers.tron.network/reference/get-trc20-transaction-info-by-account-address)

## Ce que représente une relation

- **Transfert, appel et autorisation** sont des événements distincts. La preuve conserve les adresses, le bloc, l’index disponible, la source et le contenu du reçu exploité. Le graphe représente des interactions observables. L’attribution d’une adresse à une personne demande une preuve indépendante. Les libellés de protocoles indiquent leur source et les notes privées restent propres au dossier.
- **Bitcoin** conserve les transactions intermédiaires. Pour suivre chronologiquement une sortie dépensée, la transaction suivante doit référencer le même couple `txid/vout`. Une transaction à plusieurs entrées et sorties ne fournit pas d’affectation individuelle des fonds entre elles.
- **Wormhole WTT** relie Ethereum, BNB Smart Chain et Solana à partir de l’émetteur, de la séquence et des preuves d’émission et de réception. **Circle CCTP V2** relie les transferts USDC entre Ethereum et Solana à partir du message, du nonce et de la réception exécutée. Une destination suggérée par un indexeur doit être confirmée sur chaîne avant d’apparaître comme pont. Les autres protocoles peuvent apparaître par leurs interactions locales. [Exemple Wormhole dans le dépôt](../tests/fixtures/wormhole-709468.json) · [Ouvrir WormholeScan](https://wormholescan.io/#/tx/0xb9469d8bbc1392fee3c2beb0625ccf790cddb94af6f3b845ca0e655457849f2d) · [Exemple CCTP V2](https://eth.blockscout.com/tx/0x2b7c228ba750cb3109621d6625a1a42f9935c184706a0fa581e34363062db859)
- **Chronologie** utilise l’ordre des blocs, des transactions et des instructions lorsque ces positions sont disponibles. Un pont vérifié ouvre les opérations de ses deux reçus. Pour les réseaux à comptes, une succession compatible décrit une piste d’enquête et ne démontre pas la provenance individuelle de fonds fongibles.

## Persistance et architecture

| Composant | Responsabilité |
| --- | --- |
| `packages/core` | Identifiants qualifiés par réseau, validation des clés et adresses, montants, types de relations et libellés sourcés. Une clé secp256k1 peut produire plusieurs formats Bitcoin, présentés au choix. |
| `apps/server/adapters` | Pagination des index, lecture des reçus, normalisation des événements et vérification des deux côtés d’un pont. |
| `apps/server/scheduler.ts`, `jobs.ts` | Réservation des travaux par lots, rotation des dossiers et remplacement de chaque tâche terminée. PostgreSQL répartit les baux entre workers avec `SKIP LOCKED`. |
| `apps/server/engine.ts`, `reads.ts` | Lecture partagée des reçus, curseurs par branche, contrôle des baux et publication transactionnelle des preuves et des limites. |
| `apps/server/adapters/transport.ts` | Plafonds HTTP par origine et par processus, temporisation selon `Retry-After` et remontée progressive du débit. |
| `apps/server/db.ts`, `store.ts`, `chronology.ts`, `flows.ts` | Stockage transactionnel, requêtes de graphe, profils, chemins et voisinage chronologique. |
| `apps/server/app.ts` | API locale `/api/v1`, progression par SSE et exports cohérents en JSON ou CSV. |
| `apps/web/src/map` | Placement par arbre de découverte, Web Worker pour les graphes denses, scène WebGL 2 persistante, sélection des courbes et rendu de secours Canvas 2D. |
| `apps/web/src` | Interface Vue 3 en français et en anglais avec le thème Accueil de gen-vue, table des nœuds, inspecteur et journal. Les révisions du graphe actualisent la carte au fil de la collecte. |

L’Atlas en ligne et le lecteur de dossiers hors ligne partagent les mêmes composants Vue et le même moteur de carte. Le lecteur embarque le thème, les polices et SQLite dans l’export pour fonctionner sans réseau.

Chaque point conserve un bloc de référence par chaîne. La première exploration utilise la date de création du point. Une réexploration peut avancer cette référence. Le dernier bloc couvert par index indique jusqu’où chaque branche a été vérifiée. Une divergence détectée lors du contrôle de la référence relance la collecte du point. Les identifiants de relation et les curseurs persistants empêchent les cycles et les pages répétées de gonfler les résultats. Les plafonds optionnels portent sur la profondeur, les nœuds, les événements ou la durée. Le périmètre accepte aussi des adresses d’arrêt, des dates, un sens, des types et des seuils par actif.

L’état **Exploration complète** indique que la file est épuisée pour le périmètre, les sources et les blocs retenus. **Limite atteinte** et **Couverture partielle** conservent les motifs de fin de branche. Un point clos sans événement affiche **Aucune relation trouvée** et propose **Revérifier ce dossier** au même bloc. Pour rechercher des transactions ultérieures, sélectionnez l’adresse de départ puis **Réexplorer cette branche → Actualiser les nouveautés**. Les dates du point s’appliquent aussi à cette recherche.

Sur TRON mainnet, le worker interroge TronGrid pour les historiques. Par défaut sans clé, il lit les blocs, les reçus et l’état confirmé auprès du nœud PublicNode. Avec une clé TronGrid, il utilise TronGrid pour ces lectures. Un `TRON_API_URL` personnalisé sert également de nœud, sauf si `TRON_NODE_URL` désigne un autre serveur. Si une lecture intégrale renvoie trois historiques vides, le worker contrôle l’activation du compte. Une activation antérieure au bloc et des index vides donnent une couverture partielle. Lors d’une lecture limitée à une période, un résultat vide indique qu’aucune transaction n’y a été trouvée. Un quota conserve le curseur pour la reprise automatique. [État de compte TRON confirmé](https://developers.tron.network/reference/walletsolidity-getaccount) · [Nœud TRON PublicNode](https://tron.publicnode.com/)

Pour les noms publics TRON, le collecteur transmet uniquement l’adresse consultée à TRONSCAN. Le relevé est réutilisé pendant 24 heures après une vérification réussie. La première ouverture d’une fiche antérieure à cette prise en charge déclenche la mise à jour. Aucun appel n’est fait en mode hors ligne ou dans les démonstrations. Dans le fichier `.env`, `TRONSCAN_PUBLIC_NAMES=0` désactive ces consultations et `TRONSCAN_API_KEY` permet de renseigner la [clé dédiée de TRONSCAN](https://docs.tronscan.org/en/api/api-keys). La clé TronGrid reste séparée.

Par défaut, le collecteur exécute jusqu’à **12 travaux**, dont **6 par réseau**. Chaque processus autorise **12 requêtes HTTP**, dont **4 par origine**. Les variables `TRACER_CONCURRENCY`, `TRACER_CHAIN_CONCURRENCY`, `TRACER_HTTP_CONCURRENCY` et `TRACER_HOST_CONCURRENCY` ajustent ces valeurs dans `.env`. Sur TronGrid public sans clé, les départs de requêtes sont espacés d’une seconde entre les processus. `TRON_REQUEST_INTERVAL_MS` règle cet espacement. Les quotas de stockage du point et de l’instance s’appliquent aussi aux explorations sans plafond de nœuds ou d’événements. Pour mettre à jour les services, exécutez `sh ./cryptotracer.sh update`. Le volume PostgreSQL conserve les points et les curseurs.

Sur une carte dense, les groupes rassemblent des nœuds par réseau, type et profondeur. Déplier un groupe révèle ses membres et les événements qui les relient. Par défaut, la carte affiche les deux types de liens. Le menu **Types de liens** distingue les liens masqués, les liens réunis sur un même tracé et les liens internes aux groupes. Les connexions nécessaires, les ponts, les liens du nœud sélectionné et ceux portant les cinq plus gros transferts positifs de chaque actif restent prioritaires. Le journal conserve les événements individuels derrière les liens regroupés.

Les agrégats de l’Atlas sont indexés par paire, type de relation et actif. Une écriture invalide les paires touchées dans la même transaction. Le collecteur les réindexe par lots. Les lectures combinent les résumés à jour et les preuves des paires en attente, en dédupliquant aussi les transactions qui traversent plusieurs liens visibles. Les réponses partagées entre onglets sont liées à la révision du graphe. Le journal et la chronologie paginent sur des clés stables. Sur Bitcoin, la dépense d’une sortie est reliée par son identifiant de transaction et son index de sortie, y compris au sein d’un même bloc.

## Reconstituer un montant

Dans l’Atlas, ouvrir **Scénarios** en bas de la carte. **Suivre un envoi** part d’une sortie de la racine. **Rechercher l’origine d’une réception** part du montant net encaissé et cherche quels crédits antérieurs de l’expéditeur ont pu le financer. Les deux actions sont aussi disponibles sur une preuve de transfert. Le calcul conserve sa version des preuves pendant que le dossier continue sa collecte. **Partir d’une transaction connue** accepte un hash ou une signature Solana. Confirmez le réseau et choisissez le mouvement voulu dans le reçu. **Montant à suivre** accepte le crédit net entier ou une fraction positive. Sur Bitcoin, choisir la sortie précise de la transaction.

Pour un paiement de **500 TRX de A vers B**, choisissez **Rechercher ce qui a financé A** sur le reçu. La recherche d’origine est sélectionnée par défaut. **Par adresse et montant** permet aussi de choisir les transferts envoyés ou reçus à une adresse du dossier. Sélectionnez l’actif et le montant. Les crédits nets exacts apparaissent avant les transferts dont une fraction suffirait.

Dans **Financements directs**, un apport de C de 300 TRX et un apport de D de 200 TRX forment une hypothèse. Un paiement distinct de E de 500 TRX en forme une autre. Ouvrez la première et choisissez **Déplier un niveau** pour voir, sous C, les reçus de X et Y pour 180 et 120 TRX. Ces montants expliquent les 300 TRX de C. Le principal reste de 500 TRX. **Voir les variantes** compare les origines compatibles avec les mêmes crédits directs. Sur la carte, sélectionner une adresse visitée plusieurs fois donne accès à chacun de ses mouvements.

Si le dossier ne contient qu’une partie de la transaction, la recherche consulte le fournisseur configuré pour retrouver les autres mouvements. La mention **Reçu incomplet** indique que la sélection se limite aux preuves disponibles.

Pour une réception de 500 TRX, une hypothèse peut combiner deux apports de 300 et 200 TRX, puis remonter les 300 TRX à deux crédits de 180 et 120 TRX. La carte place le bénéficiaire au centre et oriente les flèches dans le sens des paiements. **Financements combinés uniquement** isole les hypothèses à plusieurs apports. **Sources possibles** affiche les bornes par adresse et permet de vérifier une contribution exacte. Le bilan distingue les sources atteintes, le montant encore inexpliqué et les frais documentés.

Si les preuves expliquent 350 des 500 TRX, ouvrir l’hypothèse puis **Compléter cette branche et recalculer** sous les 150 TRX inexpliqués. Le collecteur recherche les preuves concernant le compte et l’actif avant la dépense, aux blocs de référence du dossier. **Scénarios** et **Exploration → Suivi → File et processus** affichent sa progression. **Ouvrir le calcul enrichi** affiche la nouvelle version. Le calcul initial reste accessible dans **Calcul conservé**. Depuis une source déjà identifiée, **Rechercher le financement de…** poursuit aussi l’enquête d’un niveau.

Dans **Bilan et branches**, épinglez une hypothèse A et ouvrez-en une autre de la même lecture pour comparer les soldes, les preuves communes et la première divergence. Cliquez sur un minimum ou un maximum pour ouvrir une hypothèse qui réalise cette borne. La chronologie du scénario et les exports JSON et CSV conservent les références de sa version.

Le calcul utilise les preuves locales par défaut. Pour interroger les sources, cochez **Autoriser une collecte complémentaire** et choisissez son budget avant le lancement. Les valeurs proposées sont quatre niveaux, 200 nouveaux reçus et cinq minutes de collecte active. Elle traite jusqu’à deux lectures de reçus à la fois par dossier. Vous pouvez la suspendre, reprendre au même curseur ou accorder un nouveau budget.

Les échanges SunSwap V2, Uniswap V2, PancakeSwap V2 et Raydium CPMM demandent un pool ou programme identifié et deux mouvements appariés. Les enveloppements natifs documentés conservent la fraction suivie. Si 20 USDC suivis participent à un échange de 100 USDC contre 2 SOL, la part attribuable se situe entre 0 et 2 SOL. **Examiner la borne haute** ouvre ce cas en SOL. Le scénario conserve les deux unités et les frais séparément.

**Transferts entiers** attribue chaque mouvement retenu en entier. **Attribution partielle** permet qu’une partie d’un paiement provienne d’autres fonds. Les deux lectures suivent les branches accessibles sur toute la version des preuves. Un même scénario peut répartir 500 TRX en 300 et 200, subdiviser chacune de ces sommes, puis réunir deux fragments avant un nouveau transfert. Chaque unité attribuée ne finance qu’une seule dépense à la fois.

Dans **Bilan et branches**, cocher **Fragmentations uniquement** pour isoler les hypothèses où un crédit se répartit entre plusieurs sorties ou entre une sortie et un reliquat attribué à sa destination. Le classement privilégie le montant du principal reconstitué, puis les branches documentées. Sélectionner une hypothèse la projette sur la carte. **Carte seule** agrandit la vue et **Ouvrir les résultats** ramène au bilan de cette hypothèse. Déplier un niveau permet de retrouver les crédits qui financent chaque transfert et d’ouvrir les preuves correspondantes. Les exports JSON et CSV conservent cette filiation.

Sur la carte d’un scénario, sélectionnez une adresse pour retrouver tous ses passages dans l’hypothèse. Chaque étape distingue le montant observé du montant attribué et ouvre sa preuve archivée. **Fiche précédente** ramène à la même liste.

**Destinations** donne les montants minimum et maximum par adresse pour toutes les reconstitutions complètes de la lecture choisie. Les bornes de deux adresses différentes peuvent venir de scénarios distincts. **Vérifier un montant à une adresse** recherche un témoin pour une valeur précise. **Preuves et couverture** détaille les blocs, les filtres et les lacunes de la collecte. Les anciens calculs restent consultables. **Recalculer récursivement** utilise leurs preuves archivées.

Le moteur travaille exclusivement sur les preuves locales. Le bilan distingue les destinations, les frais effectivement documentés et attribués, le reliquat justifiable et le montant inexpliqué. Un solde d’ouverture inconnu laisse plusieurs financements possibles. Les ponts Circle CCTP V2 et Wormhole WTT exigent des mouvements appariés et quantifiés. Les lacunes de couverture et les mouvements dont l’ordre reste indéterminé sont consultables dans le tiroir.

La collecte et les calculs peuvent reprendre indépendamment. Chaque demande conserve sa version, y compris après une reprise de collecte. Le processus `npm run simulation` utilise des threads de calcul et une file persistante dans la base du projet. `TRACER_SIM_THREADS` ajuste le parallélisme. Par défaut, le moteur réserve un cœur lorsque la machine en possède plusieurs et adapte le pool à la mémoire disponible. Les variantes fractionnaires sont représentées par des témoins et des bornes. Les dossiers très ramifiés peuvent être suspendus et repris.

Dans **Scénarios**, **Chercher des pistes** examine les preuves locales par pages. Chaque piste indique les pièces qui documentent une dispersion, un regroupement, un pont vérifié ou la rencontre de plusieurs départs. **Examiner les nœuds suivants** poursuit cette lecture. Choisissez une piste, vérifiez le mouvement et le montant, puis cliquez sur **Lancer la reconstitution**. Les anciens calculs automatiques restent dans l’historique. Ceux qui étaient en cours lors de la mise à jour attendent une reprise explicite.

## Développer et vérifier

Avec Node.js 24.14 ou plus récent, lancer ces deux commandes depuis la racine du dépôt. npm installe `@ogen-technologies/gen-vue` depuis l’archive incluse dans le projet et télécharge les autres dépendances depuis le registre npm public. L’installation locale et la construction Docker fonctionnent sans compte OGEN.

```sh
npm ci
npm run dev
```

Le lanceur de développement démarre Vite, l’API, la collecte et le moteur de simulation. Par défaut, la base locale se trouve dans `.data/projects.sqlite`. `TRACER_SQLITE` permet de choisir son chemin. Avec `DATABASE_URL`, les mêmes services utilisent PostgreSQL. Après le démarrage, ouvrez l’adresse indiquée par Vite, généralement `http://127.0.0.1:5173/`.

Pour retrouver les projets de Docker, utilisez `sh ./cryptotracer.sh start`. Sans `DATABASE_URL` ni `TRACER_SQLITE`, `npm start` lance cette même commande. Si l’une de ces variables est définie, `npm start` utilise la base indiquée et démarre les trois processus de la version compilée. Pour utiliser la base locale par défaut hors Docker, exécutez `npm run build` puis `npm run start:local`. La console affiche la base et son adresse dans le terminal.

Si **Exploration → Suivi** indique **En attente du collecteur**, ouvrez **File et processus**. Vérifiez la base de cette console via `/api/v1/health` et le dernier signal du collecteur. Le collecteur de Docker lit uniquement la file de sa base PostgreSQL. Pour gérer les processus séparément hors Docker, lancez `npm run console`, `npm run worker` et `npm run simulation` dans trois terminaux avec la même configuration.

```sh
npm run build
npm test
npm run bench:simulation
npm run bench:dispatch
npm run bench:atlas
npm run bench:zip64
```

La suite rejoue des reçus publics de `tests/fixtures`, des interruptions, des doublons, des limites, une réorganisation et une enquête de 100 000 événements. Pour inclure les parcours Chromium et Firefox, lancez `npx playwright install --with-deps chromium firefox` sous Linux ou `npx playwright install chromium firefox` sur les autres systèmes pris en charge. Le test PostgreSQL démarre une instance éphémère avec `initdb` et `pg_ctl` dans `TEST_PG_BIN`. Exécutez la suite sous un utilisateur ordinaire. Le rapport indique les intégrations ignorées quand ces exécutables sont absents.

Le banc `bench:dispatch` mesure le 95e centile du temps de réponse de la commande de changement de mode et de la réservation de six tâches sur des files synthétiques de 180 000, 480 000 et 1 000 000 de travaux. Il utilise SQLite en mémoire ou une base PostgreSQL temporaire si `TEST_PG_BIN` est renseigné. Ajoutez `TRACER_EXPLAIN=1` pour voir les plans d’exécution.

Les mesures Atlas utilisent des dossiers synthétiques de 100 000 puis 1 000 000 de relations. Le script affiche séparément l’indexation, la préparation du fichier, la première lecture de la vue compacte et le 95e centile des lectures suivantes. Il faut prévoir plusieurs Gio temporaires. La variable `ATLAS_BENCH_TMP` choisit leur emplacement. Le banc ZIP64 vérifie une base SQLite creuse de plus de 4 Gio, sa dernière page dans WebAssembly et le contrôle CRC avec `unzip`. Les tests navigateur hors ligne utilisent les installations Playwright de Chromium et Firefox.

Après `npm run build`, exécuter `TRACER_SCENE_NODES=8049 node --test tests/map-throughput.test.ts` avec Chromium pour mesurer la carte pendant la collecte. Le test applique huit mises à jour de montant dans chaque projection. Il affiche les lectures de flux, les recalculs de disposition et les temps de rendu, puis vérifie la continuité d’affichage pendant deux découvertes successives.

### Mettre à jour gen-vue

L’archive npm publiée du framework et sa licence ISC se trouvent dans [vendor/gen-vue](../vendor/gen-vue/). `npm ci` vérifie son empreinte SHA-512 avec `package-lock.json`.

Pour changer de version, remplacer l’archive et sa licence, puis modifier ensemble le chemin `file:` du `package.json` racine et la version exacte dans `apps/web/package.json`. Régénérer le verrou avec `npm install --package-lock-only` et vérifier la mise à jour avec `npm ci` puis `npm run build`.

## Contribuer et réutiliser le projet

Le code du projet est distribué sous la licence publique générale GNU version 3 uniquement (GPL-3.0-only). Les bibliothèques et polices embarquées conservent leurs licences respectives. [Licence du projet](../LICENSE) · [Mentions des dépendances](../THIRD_PARTY_NOTICES.md)

Pour signaler un bug ou proposer une amélioration, ouvrez [GitHub Issues](https://github.com/ogen-technologies/gen-cryptotracer/issues). Pour proposer un changement ou signaler un problème sensible, consultez les guides du projet. [Contribuer](../CONTRIBUTING.md) · [Signaler un problème de sécurité](../SECURITY.md)


## Stockage et retrait de branches

Le nettoyage des données privées d’un dossier se fait en arrière-plan et reprend après un redémarrage.

Ouvrez **Outils → Stockage du projet** pour voir les limites de la carte commune et du projet, puis les nœuds principaux et les dossiers. Les alertes passent en tête de liste. Dépliez une ligne pour régler son quota ou vérifier un blocage. Les données d’un ancien nœud principal restent comptées après son retrait. Pour accéder directement à un point, utilisez **Nœuds principaux → Stockage** sur sa ligne ou **Exploration → Suivi → Gérer le stockage**.

La file de collecte appartient au nœud principal. Les preuves peuvent aussi alimenter la carte commune. Le projet comptabilise les deux ainsi que les dossiers et les données mutualisées. Chaque preuve partagée y compte une seule fois. Par défaut, le point, la carte et le projet ont chacun un plafond de **2 Gio**. Ces plafonds s’appliquent simultanément. Les scénarios disposent de la moitié du quota de leur dossier, soit **1 Gio** initialement. L’instance dispose de **32 Gio**, avec **5 Gio de réserve par volume**.

- **Stockage à vérifier** indique qu’une écriture a été annulée et que les limites actuelles permettent une vérification. Choisissez **Vérifier et débloquer** sur le point ou dans la vue du projet. Les points encore à leur limite restent bloqués. La vérification et le changement de quota laissent les collectes et les calculs en pause.
- Si un quota est atteint, libérez de l’espace ou ajustez le plafond indiqué. Une limite propre à un point laisse ses voisins disponibles. Une limite de la carte commune concerne les collectes qui l’alimentent.
- **Mesure du disque indisponible** indique que la mesure manque ou a expiré. Vérifiez la disponibilité du volume puis réessayez. **Réserve disque atteinte** tient compte des écritures depuis la dernière mesure et des réservations d’exports en cours.

**Reprendre l’exploration** vérifie aussi le stockage. Les lacunes déjà signalées restent visibles pendant la relecture. Le collecteur met à jour chaque lacune quand il traite la tâche concernée.

La fiche d’un nœud et la sélection multiple du tableau proposent **Retirer une branche**. L’aperçu indique les relations sortantes, les branches entrantes devenues isolées, les départs protégés, les notes et les reçus partagés. **Exclure de l’enquête** garde une copie réintégrable. **Purger les données propres** est définitif. Les identifiants restent exclus jusqu’à **Autoriser la redécouverte**. Les anciennes versions de preuves restent consultables dans les scénarios conservés.

Le panneau **Stockage** permet de supprimer un fichier préparé ou une famille de calculs après vérification de son périmètre. La purge libère des pages réutilisables en base. Le compactage physique est une opération de maintenance distincte. La commande `sh ./cryptotracer.sh update` met à jour l’application en conservant les volumes et l’état des services déjà arrêtés. [Guide d’exploitation](operations.md#storage-and-branch-removal)
