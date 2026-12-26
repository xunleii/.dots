# Tickets en cours

Panneau de droite pour Orca. Il affiche mes tickets (Jira, GitLab, GitHub) et les merge requests (GitLab) ou pull requests (GitHub) qui les concernent, en arbre ticket -> MR, plus les MR ouvertes de mon équipe. Le worker du plugin fait tous les appels aux plateformes ; le panneau n'a pas d'accès réseau.

## Ce que fait le plugin

- **Moi** : mes tickets assignés, plus les tickets cités par mes MR. Chaque ticket liste ses MR ouvertes et ses MR mergées ou fermées récentes (10 au plus par ticket). Les MR sans ticket connu forment un groupe à part. Les MR d'un collègue sur un de mes tickets apparaissent aussi ici.
- **Équipe** : les MR ouvertes des personnes listées dans l'équipe de chaque connexion MR, rangées par ticket quand le ticket est connu.
- **Filtres** : En cours, À débloquer (ticket non terminé dont une MR est bloquante, règle `urgent` de `src/logic.js`), Sans MR, Terminés.
- **Actualisation** : le panneau affiche d'abord le dernier brief en cache, puis lance une collecte. Une collecte automatique a lieu toutes les 5 minutes (réglage `refresh.minutes`) tant que le panneau est ouvert ; le bouton Actualiser force la collecte. Une seule collecte tourne à la fois.
- **Bouton agent** : ouvre un Claude dans le floating workspace d'Orca. Pour un ticket, Claude reçoit le contexte (statut, Epic, MR connues) et doit seulement résumer l'état, sans rien modifier. Pour une MR, Claude ouvre ou crée lui-même le workspace de la branche, puis y lance un Claude.

- **Barre de statut** : « Tickets · N à débloquer » (mes tickets) ; un clic ouvre le panneau, comme la commande « Tickets en cours : ouvrir le panneau ». La collecte tourne aussi panneau fermé, au même intervalle.

## Sources prises en charge

| Plateforme | Rôles | Tickets | MR | Clé de ticket | Lien natif ticket -> MR |
|---|---|---|---|---|---|
| GitLab (gitlab.com ou instance en https) | tickets, mrs | issues assignées à moi (`scope=assigned_to_me`) | MR ouvertes de moi et de l'équipe (GraphQL) | `groupe/projet#12` | `related_merge_requests` |
| GitHub (github.com) | tickets, mrs | issues assignées à moi (pull requests écartées) | pull requests ouvertes de moi et de l'équipe (recherche, puis GraphQL) | `owner/repo#12` | `closedByPullRequestsReferences`, et `closingIssuesReferences` de la PR |
| Jira Cloud | tickets | tickets assignés à moi | aucune | `PROJ-123` | remote links dont l'URL est une MR ou une PR |

- Statut affiché : GitLab, un label `status::X` donne le statut `X`, sinon Ouvert ou Fermé ; GitHub, Ouvert ou Fermé ; Jira, le statut Jira.
- Jira : sont gardés les tickets au statut Ready, ou de catégorie In Progress, sauf Canceled. Le filtre ne s'applique qu'à mes tickets (voir Limites).
- GitHub Enterprise Server : les chemins `{URL}/api/v3` et `{URL}/api/graphql` sont prévus, mais pas vérifiés sur une instance réelle. Jira Data Center et Server ne sont pas pris en charge.

## Configuration

### Réglages

Dans Settings d'Orca, sous le plugin : `refresh.minutes` (5) et `closed.perTicket` (10, 0 coupe la recherche des MR fermées).

### Connexions

Une connexion = une plateforme, une URL, des rôles, un périmètre et, selon la plateforme, un e-mail et une équipe. Plusieurs connexions peuvent viser la même plateforme, chacune avec son nom. Les règles sont dans `validateConnection` (`src/platforms.js`), appelée par le worker et par le panneau :

- **Nom** : obligatoire et unique (sans tenir compte de la casse). Il donne l'identifiant, en kebab-case : `Jira acme` devient `jira-acme`. L'identifiant ne change plus après création.
- **URL** : `https` obligatoire, sauf `http://localhost` et `http://127.0.0.1`. Sans chemin ni paramètres. Défauts : `https://gitlab.com` et `https://github.com`. Pour Jira, l'URL est obligatoire.
- **Rôles** : `tickets`, `mrs`, au moins un. GitLab et GitHub acceptent les deux ; Jira accepte les tickets seulement.
- **Périmètre** : GitLab, chemins de groupe ou de projet ; GitHub, `owner` ou `owner/repo` ; Jira, clés de projet (`PROJ`). Obligatoire pour GitHub avec le rôle MR, et pour GitLab avec le rôle MR quand une équipe est renseignée. Sans périmètre, les tickets assignés sont pris sur tout le compte.
- **E-mail** : obligatoire pour Jira (authentification e-mail + token), refusé pour les autres plateformes.
- **Équipe** : identifiants des personnes dont on veut les MR ouvertes (noms d'utilisateur GitLab, logins GitHub). Vide permis.
- **Token** : obligatoire à la création et quand l'hôte de l'URL change : un token n'est jamais réutilisé pour un autre hôte sans être ressaisi. En modification sans changement d'hôte, un token vide garde l'ancien.
- Une saisie invalide renvoie `invalid_params`, avec un message en français par champ fautif.

Où créer le token (`tokenUrl` dans `src/platforms.js`) :

- GitLab : `{URL}/-/user_settings/personal_access_tokens?name=Orca+-+Issue+%26+PR&scopes=read_api`. Droit `read_api`, lecture seule. Le nom du token est prérempli : « Orca - Issue & PR ».
- GitHub : `https://github.com/settings/personal-access-tokens/new?name=Orca+-+Issue+%26+PR`. Nom prérempli : « Orca - Issue & PR ». Jeton à granularité fine, en lecture : Issues, Pull requests, Metadata. Les checks CI peuvent demander un droit en plus (à vérifier).
- Jira : `https://id.atlassian.com/manage-profile/security/api-tokens`. À utiliser avec l'e-mail du compte.

### Stockage

| Donnée | Où | Contenu |
|---|---|---|
| Connexions, sans secret | stockage du plugin, clé `config.v1` | `{ connections: [...] }` : identifiant, plateforme, nom, URL, rôles, périmètre, e-mail, équipe |
| Token de chaque connexion | secrets d'Orca, clé `token.<id>` | fichier chiffré par Orca, clé dans le trousseau de l'OS |
| Dernier brief | stockage du plugin, clé `brief.v3` | tickets et MR en clair (titres, URL), jamais de token |

- Le token n'est renvoyé par aucune requête (`config.get` ne donne que `hasToken`), ni dans le brief, ni dans un message d'erreur : toute occurrence est remplacée par `***`.
- Si Orca n'a pas de trousseau disponible (`protection: unavailable`), l'enregistrement d'un token est refusé avec un message clair. Il n'y a pas de repli en clair.
- Une connexion sans token apparaît en échec (« Token manquant. ») dans les sources.
- `config.remove` supprime la connexion et son token.

### Écran de configuration

L'écran est une vue du panneau (`src/panel/config.js`) : liste des connexions, formulaire d'ajout et de modification, test de connexion, suppression en deux clics. Le panneau l'ouvre quand aucune source n'existe, et l'engrenage de l'en-tête l'ouvre à tout moment. Les mêmes opérations restent disponibles par les requêtes `config.*` ci-dessous.

## Appels en ligne de commande

Le dossier du plugin doit être chargé dans Orca comme plugin de développement. Syntaxe :

```sh
orca plugin dev request . <requête> --data '<json>'
```

| Requête | Entrée | Sortie |
|---|---|---|
| `config.get` | aucune | connexions (sans token, avec `hasToken`) et `protection` |
| `config.save` | `{ connection, token? }` | même forme que `config.get` ; crée une connexion, ou remplace celle dont l'`id` est donné |
| `config.remove` | `{ id }` | même forme ; supprime la connexion et son token |
| `config.test` | `{ id }` ou `{ connection, token? }` | `{ ok: true, user }` ou `{ ok: false, message }` ; aucun effet de bord |
| `brief.get` | aucune | dernier brief en cache, ou `null` |
| `brief.refresh` | aucune | collecte réelle avec les tokens enregistrés ; échoue en `action_failed` si toutes les sources échouent |
| `claude.open` | `{ kind: 'ticket', key, title }` ou `{ kind: 'mr', url, ref, branch, ticket, title }` | lance un agent réel (`orca agent launch`) : ne pas l'appeler pour un simple test |

Exemples :

```sh
orca plugin dev request . config.get
orca plugin dev request . config.save --data '{"connection":{"name":"Jira acme","platform":"jira","baseUrl":"https://acme.atlassian.net","roles":["tickets"],"scope":["PROJ"],"email":"vous@exemple.com"},"token":"<jeton>"}'
orca plugin dev request . config.test --data '{"id":"jira-acme"}'
orca plugin dev request . config.remove --data '{"id":"jira-acme"}'
orca plugin dev request . brief.refresh
```

- Pour modifier une connexion sans changer son token, omettre `token` (l'hôte doit rester le même).
- Ne jamais écrire un vrai token dans une commande : il resterait dans l'historique du shell. Les exemples utilisent `<jeton>`.

## Ajouter une plateforme

Une plateforme tient en trois fichiers, sans rien changer dans le panneau :

1. `src/sources/<plateforme>.ts` : exporte un `Adapter` (`tickets` et/ou `mrs`) qui implémente `TicketSource` et `MrSource`, définis dans `src/sources/types.ts`. Le plus court à copier est `src/sources/jira.ts`. Le motif `keyPattern` est facultatif ; s'il existe, il active le repli par clé (titre, puis branche) pour cette plateforme.
2. `src/platforms.js` : une entrée dans `PLATFORMS` (libellé, rôles permis, URL par défaut, besoin d'un e-mail, libellé et aide du périmètre, signe de MR, `tokenUrl(baseUrl)`, `tokenHelp`).
3. `src/sources/index.ts` : une ligne dans `adapters`.

`src/collect.test.ts` ajoute un adaptateur factice et vérifie que ses tickets arrivent dans le brief : c'est le modèle pour tester la nouvelle plateforme.

## Liaison ticket -> MR

La liaison est une fonction pure, `linkMrs` (`src/collect.ts`) :

1. Lien natif : une MR ouverte dont l'URL figure dans les liens natifs d'un ticket lui est rattachée. Les liens vers des MR mergées ou fermées alimentent la liste des MR fermées du ticket. Une PR GitHub peut aussi donner son ticket directement (`closingIssuesReferences`).
2. Repli : pour une MR restée libre, la clé Jira est cherchée dans le titre, puis dans la branche (insensible à la casse).
3. Une MR n'appartient qu'à un seul ticket. Le lien natif passe avant le repli. Une MR sans ticket reste dans son groupe à part.
4. MR fermées : les liens natifs d'abord ; sinon, la clé est cherchée sur chaque source de MR, 10 résultats au plus.

Une source en panne n'arrête pas les autres : son statut passe à `ok: false` avec le message, sans secret. Si toutes les sources échouent, `brief.refresh` échoue en `action_failed`. Sans connexion, la collecte renvoie un brief vide.

## Développement

```sh
export PATH="/Applications/Orca.app/Contents/Resources/bin:$PATH"
cd /chemin/vers/tickets-en-cours
orca plugin test .        # tous les *.test.ts (Node, fetch injecté : aucun appel réel)
orca plugin validate .    # manifeste et capacités
orca plugin dev reload .  # recharge le worker dans Orca
orca plugin shot . --panel tickets-en-cours --theme dark --width 360 --out /chemin/vers/capture.png
```

- `orca plugin shot` accepte `--theme light` et `--width 280` pour les autres cas.
- Après `orca plugin dev reload .`, fermer puis rouvrir le panneau : un panneau ouvert garde son ancien code.
- Un handler du worker ne renvoie jamais `undefined` : Orca refuse une réponse qui n'est pas du JSON.
- Le panneau n'est pas couvert par les tests Node. Vérifier son rendu par capture (clair, sombre, 360 et 280 px) et dans Orca.
- Les commentaires `ponytail:` marquent chaque raccourci connu (pagination, plafond). Les commentaires `à vérifier :` marquent les champs non confirmés sur une instance réelle.

Fichiers principaux :

| Fichier | Rôle |
|---|---|
| `src/worker.ts` | requêtes `brief.*`, `claude.open`, enregistrement des requêtes `config.*` |
| `src/collect.ts` | collecte, liaison ticket -> MR, arbres Moi et Équipe |
| `src/config.ts` | connexions, tokens, requêtes `config.*` |
| `src/platforms.js` | métadonnées et validation des plateformes (worker et panneau) |
| `src/sources/` | un adaptateur par plateforme, registre `index.ts`, types |
| `src/protocol.ts` | contrat entre le worker et le panneau |
| `src/logic.js` | règles d'affichage pures (filtres, tri, pastilles) |
| `src/panel/` | panneau HTML, CSS, vue de configuration |
| `src/fixture.ts` | brief d'exemple pour les tests et les captures |

## Limites connues

- **Pagination** : une seule page de 100 résultats par requête (issues, recherches GitHub, requêtes Jira), sans suivre la pagination. GitLab : 100 MR ouvertes au plus pour moi, 50 par membre de l'équipe. Au-delà, des tickets ou des MR peuvent manquer.
- **GitLab** : les MR de l'équipe et les MR fermées ne sont cherchées que dans le premier groupe du périmètre ; mes MR ouvertes viennent de tout le compte. La recherche de MR fermées n'a lieu que si un périmètre est défini.
- **GitHub** : 12 checks au plus par PR, 100 fils de discussion par PR, lots de 10 PR par requête GraphQL. Pour une clé Jira, la recherche de PR fermées ne porte que sur le titre.
- **Jira** : Cloud seulement (e-mail + token, `/rest/api/3`).
- **Jira, lien « Développement »** : non implémenté. Seuls les remote links dont l'URL est une MR ou une PR sont lus, et leur état est supposé ouvert.
- **Jira, filtre** : le filtre d'affichage ne s'applique qu'à mes tickets. Un ticket Jira cité par une MR s'affiche sans ce filtre.
- **Repli par numéro** : aucun pour GitHub et GitLab (`#12` est ambigu). Une MR ne se rattache à une issue que par le lien natif de la plateforme.
- **GitHub Enterprise Server** : chemins d'API non vérifiés. Le lien de création de token ne mène qu'à github.com.
- **À vérifier sur une instance réelle** : statut et catégorie Jira, champ `parent` (Epic), `references.full` GitLab, champs GraphQL GitHub (`latestOpinionatedReviews`, `contexts`), droits minimaux du token GitHub.
