# Filon

**Filon** est une petite application web statique pour consulter les offres d'emploi publiées en données ouvertes par le Forem (Belgique), les filtrer, puis ouvrir la fiche officielle de l'offre sur [leforem.be](https://www.leforem.be/) pour y postuler.

> Application non officielle, sans lien avec le Forem. Les candidatures se font sur le site du Forem.
> Filon ne collecte aucune donnée personnelle.

## Fonctionnalités

- Recherche libre dans l'intitulé, le métier et le nom de l'employeur.
- Filtres combinés (ET logique), appliqués côté serveur :
  - région ou province ;
  - commune ou code postal (4 chiffres → code postal, sinon nom de commune) ;
  - « Autour de moi » (géolocalisation du navigateur, rayon de 5, 10, 25 ou 50 km) ;
  - domaine d'activité (liste avec recherche parmi tous les secteurs) ;
  - offres qui demandent une expérience ;
  - type de contrat, régime de travail, niveau d'études, langue ;
  - date de publication (7, 14 ou 30 derniers jours).
- Compteurs d'offres à côté de chaque valeur, recalculés selon les autres filtres actifs.
- Filtres actifs affichés sous forme de puces, supprimables une à une, et bouton « Réinitialiser ».
- Tri : plus récentes d'abord, ou fin de diffusion la plus proche.
- État des filtres dans l'URL : une recherche se partage et se recharge.
- Pagination « Charger plus » (20 offres à la fois).
- Nouvelles offres en direct : toutes les 5 minutes, Filon vérifie si de nouvelles offres correspondent à la recherche affichée ; un bandeau « 3 nouvelles offres · Afficher » les ajoute en haut de la liste.
- Alerte par mot-clé (par exemple « namur ») avec notification du navigateur, tant que la page est ouverte. Voir [Alertes](#alertes).
- Alertes sur téléphone, même site fermé, grâce à une tâche GitHub Actions et à l'application ntfy. Voir [Alertes sur téléphone (ntfy)](#alertes-sur-téléphone-ntfy).
- Lien « Chercher aussi sur Indeed » sous les résultats : il ouvre la recherche d'Indeed Belgique (`https://emplois.be.indeed.com/jobs?q=…&l=…`) avec le même mot-clé et le même lieu. Les offres Indeed ne sont pas affichées dans Filon : Indeed ne les publie pas en données ouvertes et interdit leur récupération automatique.
- Interface en français, responsive (mobile d'abord) et accessible : labels, focus visible, contrastes AA, navigation au clavier, annonces pour lecteurs d'écran.

Ce que l'application **ne fait pas**, faute de données : le jeu de données ne contient ni salaire ni nombre d'années d'expérience. Il n'y a donc pas de filtre sur ces critères, et rien n'est déduit du texte des offres.

## Structure

```
.
├── index.html       Page unique
├── css/style.css    Styles (mobile d'abord)
├── js/api.js        Appels à l'API Opendatasoft (where, refine, facettes, erreurs)
├── js/app.js        État, filtres, URL, rendu, veille des nouvelles offres
├── js/alertes.js    Alerte par mot-clé dans le navigateur (notifications)
├── sw.js            Service worker minimal : clic sur les notifications (aucun cache)
├── scripts/alertes-ntfy.mjs          Script des alertes sur téléphone (Node, sans dépendance)
├── .github/workflows/alertes-ntfy.yml Tâche planifiée qui lance ce script
├── .nojekyll        Désactive Jekyll sur GitHub Pages
├── LICENSE          Licence MIT (code)
└── README.md
```

100 % statique : HTML, CSS et JavaScript en modules ES. Pas de framework, pas d'étape de build, pas de backend, pas de clé d'API. Les appels partent directement du navigateur.

## Lancer en local

Les modules ES ne se chargent pas depuis `file://` : il faut un petit serveur HTTP.

```bash
cd filon
python -m http.server 8000
```

Ouvrez ensuite <http://localhost:8000>.

La géolocalisation fonctionne sur `localhost` (considéré comme sécurisé par les navigateurs) et sur GitHub Pages (https).

## Publier sur GitHub Pages

1. Créez un dépôt sur GitHub et poussez-y le contenu de ce dossier sur la branche `main` (les fichiers `index.html`, `css/`, `js/`, `.nojekyll`… doivent être à la racine du dépôt) :

   ```bash
   git init
   git add .
   git commit -m "Première version de Filon"
   git branch -M main
   git remote add origin https://github.com/<votre-compte>/<votre-depot>.git
   git push -u origin main
   ```

2. Sur GitHub, ouvrez le dépôt, puis **Settings → Pages**.
3. Dans **Build and deployment**, choisissez **Source : Deploy from a branch**.
4. Dans **Branch**, sélectionnez **main** et le dossier **/ (root)**, puis cliquez sur **Save**.
5. Patientez une à deux minutes : l'adresse du site s'affiche en haut de la page **Settings → Pages**, sous la forme `https://<votre-compte>.github.io/<votre-depot>/`.

Le fichier `.nojekyll` indique à GitHub Pages de servir les fichiers tels quels, sans passer par Jekyll.

## Alertes

Les offres Facebook ne peuvent pas être ajoutées : Meta ne fournit pas d'API pour lire les annonces des groupes ou des pages, et leur récupération automatique est interdite. Les alertes portent donc uniquement sur le jeu de données du Forem, qui est rafraîchi au fil de la journée.

### Dans la page

- **Recherche affichée.** Toutes les 5 minutes (et dès qu'on revient sur l'onglet), Filon relance la recherche en cours, triée par date. Les offres arrivées depuis son chargement sont signalées par un bandeau « N nouvelles offres · Afficher » ; un clic les ajoute en haut de la liste avec le badge « Vient d'arriver ».
- **Alerte par mot-clé.** Bouton « Créer une alerte » au-dessus des résultats. Le mot-clé est cherché dans tout le texte de l'offre (recherche plein texte `where="namur"`) : intitulé, employeur, métier, commune, mais aussi province. « namur » couvre donc toute la province de Namur.
  - À l'activation, les offres déjà en ligne sont mémorisées sans rien signaler ; seules les suivantes déclenchent l'alerte.
  - Chaque nouvelle offre apparaît dans le panneau, dans le titre de l'onglet (« (2) Filon… ») et, si vous l'autorisez, en notification du système. Au-delà de 3 offres d'un coup, une seule notification les regroupe.
  - Le mot-clé et les offres déjà vues restent dans ce navigateur (`localStorage`).
- **Limites.** Rien ne se passe quand le navigateur est fermé. Sur Android, Chrome met en pause les onglets en arrière-plan. Sur iPhone, Safari n'affiche les notifications web que pour un site ajouté à l'écran d'accueil. Pour ces cas, utilisez les alertes ntfy ci-dessous.
- **Quota.** Deux appels toutes les 5 minutes par onglet ouvert, soit environ 600 par jour, loin des 10 000 autorisés.

### Alertes sur téléphone (ntfy)

Une tâche planifiée GitHub Actions ([`.github/workflows/alertes-ntfy.yml`](.github/workflows/alertes-ntfy.yml)) lance toutes les 15 minutes environ le script [`scripts/alertes-ntfy.mjs`](scripts/alertes-ntfy.mjs). Il cherche les offres en cours qui contiennent vos mots-clés et envoie les nouvelles sur [ntfy](https://ntfy.sh), une application de notifications gratuite et open source. Pas de serveur à gérer.

Mise en place, une seule fois :

1. **Installez ntfy** sur votre téléphone (Google Play, F-Droid ou App Store).
2. Dans l'application, **abonnez-vous à un canal** au nom difficile à deviner, par exemple `filon-namur-7k3q9x2m`. Les canaux de ntfy.sh sont publics : toute personne qui connaît le nom peut lire les messages.
3. Sur GitHub, ouvrez le dépôt, puis **Settings → Secrets and variables → Actions** :
   - onglet **Secrets** → **New repository secret** : nom `NTFY_TOPIC`, valeur = le nom du canal ;
   - onglet **Variables** → **New repository variable** : nom `MOTS_CLES`, valeur `namur` (plusieurs mots-clés : `namur, comptable`).
4. Onglet **Actions** du dépôt : si GitHub le demande, autorisez les workflows. Ouvrez **Alertes ntfy** → **Run workflow**, cochez **Envoyer aussi une notification de test**, puis lancez. Vous devez recevoir l'offre la plus récente sur votre téléphone.

Fonctionnement :

- Le premier passage mémorise les offres déjà en ligne sans notifier. Ensuite, chaque nouvelle offre envoie une notification (titre, employeur, lieu, contrat) ; un appui ouvre sa fiche sur leforem.be. Au-delà de 3 offres d'un coup pour un mot-clé, une seule notification les regroupe et ouvre Filon.
- La liste des offres déjà signalées est gardée dans le cache de GitHub Actions, jamais dans le dépôt : aucun commit, et GitHub Pages n'est pas reconstruit.
- Si l'API répond « quota atteint » (les machines de GitHub sont partagées), le script essaie le miroir ODWB, puis réessaie au passage suivant.
- Le travail ne démarre que si la variable `MOTS_CLES` existe : supprimez-la pour tout arrêter.

Options : secret `NTFY_TOKEN` (canal protégé par un jeton), variables `NTFY_SERVER` (votre propre serveur ntfy) et `FILON_URL` (si Filon n'est pas à l'adresse `https://<compte>.github.io/<dépôt>/`).

À savoir :

- GitHub peut retarder les tâches planifiées de quelques minutes, voire en sauter aux heures chargées.
- Dans un dépôt public, GitHub désactive les tâches planifiées après 60 jours sans activité sur le dépôt ; il prévient par e-mail, et un clic suffit à les réactiver.
- Les minutes GitHub Actions sont gratuites pour un dépôt public. Pour un dépôt privé, une exécution toutes les 15 minutes dépasse le quota gratuit : passez le `cron` à `'0 * * * *'` (une fois par heure).
- ntfy.sh limite le nombre de messages par jour pour un usage anonyme ; le regroupement des notifications reste largement en dessous pour un ou deux mots-clés.

## L'API utilisée

Jeu de données **« Offres d'emploi Forem »**, publié par le Forem sur Opendatasoft (environ 25 000 offres, mises à jour en continu), interrogé avec l'**API Explore v2.1**.

```
BASE = https://leforem-digitalwallonia.opendatasoft.com/api/explore/v2.1/catalog/datasets/offres-d-emploi-forem
```

Un miroir existe sur le portail ODWB : `https://www.odwb.be/api/explore/v2.1/catalog/datasets/offres-d-emploi-forem`. Pour l'utiliser, changez la constante `BASE` en haut de `js/api.js`. Le domaine est déjà autorisé dans la politique de sécurité (`connect-src`) de `index.html`.

### Points d'accès

| Requête | Rôle |
| --- | --- |
| `GET {BASE}/records?limit=20&offset=0&order_by=…&where=…&refine=…` | Liste des offres. Réponse : `{ total_count, results: [...] }`. `limit` vaut 100 au maximum et `offset + limit` ne peut pas dépasser 10 000. |
| `GET {BASE}/facets?facet=secteurs&facet=lieuxtravailregion&…` | Valeurs distinctes d'un champ avec leur nombre d'offres. Accepte les mêmes `where` et `refine`. |

Chaque paramètre est encodé avec `encodeURIComponent`.

### Correspondance filtres → requêtes

| Filtre | Clause |
| --- | --- |
| Recherche libre | `where=(search(titreoffre, "…") OR search(metier, "…") OR search(nomemployeur, "…"))` |
| Région / province | `refine=lieuxtravailregion:"Province de Namur"` |
| Code postal (4 chiffres) | `refine=lieuxtravailcodepostal:"5000"` |
| Commune | `where=search(lieuxtravaillocalite, "namur")` |
| Autour de moi | `where=within_distance(lieuxtravailgeo, geom'POINT(lon lat)', 10km)` (longitude d'abord) |
| Domaine d'activité | `refine=secteurs:"…"` |
| Expérience demandée | `where=experiencerequise is not null` |
| Contrat, régime, études, langue | `refine=typecontrat:"…"`, `refine=regimetravail:"…"`, `refine=niveauxetudes:"…"`, `refine=langues:"…"` |
| Publiée depuis N jours | `where=datedebutdiffusion >= date'AAAA-MM-JJ'` |
| Tri | `order_by=datedebutdiffusion desc` ou `order_by=datefindiffusion asc` (+ numéro d'offre pour une pagination stable) |

Toutes les clauses `where` sont reliées par `AND`, et plusieurs `refine` peuvent être envoyés : les filtres se combinent donc en ET logique.

Quelques détails de mise en œuvre :

- **Compteurs des facettes.** Un `refine` sur un champ réduit la facette de ce même champ à la seule valeur choisie. Pour garder la liste complète, une facette déjà filtrée est recalculée sans son propre filtre (mais avec tous les autres). Une recherche déclenche donc un appel `records` et de un à sept appels `facets`, selon le nombre de facettes filtrées.
- **Domaines d'activité.** La facette `secteurs` renvoie au plus 100 valeurs, alors que le champ en compte plusieurs centaines. Quand vous tapez au moins 3 lettres, l'application interroge aussi `records?select=secteurs, count(*) as n&group_by=secteurs&where=search(secteurs, "…")` pour trouver les domaines moins fréquents.
- **Offres expirées.** Le jeu contient environ 1 % d'offres dont la date de fin de diffusion est passée. Elles sont masquées (`datefindiffusion >= aujourd'hui`) ; mettez `HIDE_EXPIRED` à `false` dans `js/api.js` pour les afficher.
- **Lien vers l'offre.** Chaque carte ouvre le champ `url` dans un nouvel onglet. S'il est vide, l'application utilise `https://www.leforem.be/recherche-offres/offre-detail/{numerooffreforem}`.

### Champs utilisés

`numerooffreforem`, `titreoffre`, `nomemployeur`, `metier`, `secteurs[]`, `typecontrat`, `regimetravail`, `niveauxetudes[]`, `langues[]`, `experiencerequise`, `lieuxtravaillocalite[]`, `lieuxtravailcodepostal[]`, `lieuxtravailregion[]`, `lieuxtravailgeo[]`, `nombrepostes`, `url`, `datedebutdiffusion`, `datefindiffusion`.

`lieuxtravailregion` mélange pays, régions et provinces (par exemple `["Belgique", "RÉGION WALLONNE", "Province de Namur"]`) ; la liste « Région ou province » les regroupe en « Belgique et régions », « Provinces belges » et « Hors Belgique ».

`experiencerequise` ne contient pas de durée : seulement l'intitulé d'un métier pour lequel une expérience est demandée, et il n'est rempli que pour environ 3 % des offres.

### Quota

Un visiteur anonyme peut faire **10 000 appels par jour** (compteur remis à zéro à minuit UTC). Si l'API répond `HTTP 429` ou `errorcode 10005`, l'application affiche un message clair avec l'heure de réinitialisation et un bouton « Réessayer ». Pour économiser ce quota : délai de 300 ms sur les champs texte, annulation de la requête précédente (`AbortController`), pas de nouvel appel si la recherche n'a pas changé, et pas de rechargement des facettes quand seul le tri change. Le miroir ODWB a son propre quota.

## Sécurité et vie privée

- Les données de l'API sont insérées avec `textContent`, `createElement` ou `new Option`, jamais avec `innerHTML`.
- Une politique de sécurité du contenu (CSP) limite les scripts au site lui-même et les appels réseau aux deux domaines de l'API.
- Les liens vers leforem.be s'ouvrent avec `target="_blank" rel="noopener noreferrer"`, et seules les adresses `http` ou `https` sont acceptées.
- Aucun cookie, aucune statistique de visite, aucun formulaire de candidature : la candidature se fait sur leforem.be.
- Lien Indeed : rien n'est envoyé à Indeed tant que vous ne cliquez pas. Au clic, seuls le mot-clé et le lieu (commune, code postal, région ou province) figurent dans l'adresse ouverte ; la position « Autour de moi » et les autres filtres ne sont jamais transmis. Le texte au-dessus du bouton indique ce qui sera transmis.
- Alertes dans la page : le mot-clé et la liste des offres déjà vues restent dans le `localStorage` du navigateur. Les notifications passent par un service worker minimal (`sw.js`) qui ne met rien en cache.
- Alertes ntfy : seuls le titre, l'employeur, le lieu et le contrat des nouvelles offres (des données publiques) sont envoyés sur votre canal ntfy.
- « Autour de moi » : la position est arrondie à environ 1 km, envoyée uniquement à l'API Opendatasoft pour filtrer les offres, et conservée dans l'URL pour pouvoir partager la recherche. Retirez le filtre avant de partager un lien si vous ne souhaitez pas transmettre votre position approximative.

## Licences

- **Code** : licence MIT (voir [LICENSE](LICENSE)).
- **Données** : Le Forem – [Offres d'emploi Forem](https://www.leforem.be/open-data.html), licence [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.fr). L'attribution figure en pied de page de l'application.

Filon n'utilise ni le logo ni la charte graphique du Forem.
