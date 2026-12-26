# Runs

Plugin Orca : les runs d'orchestration dans le panneau de droite, et la page d'un run (graphe, kanban, liste, timeline) avec le détail de ses tâches.

- **Panneau** « Runs », aussi ouvert par la commande « Runs : ouvrir le panneau » ou par la barre de statut.
- **Barre de statut** : `Runs N · M à traiter` (tâches en cours ; questions sans réponse et escalades non lues).
- **Page d'un run** : fichier temporaire `.orca-runs`, retiré à l'arrêt du plugin.

## Réglages (Settings → Plugins)

| Clé | Défaut | Effet |
|---|---|---|
| `refresh.seconds` | 15 | intervalle entre deux collectes, panneau ouvert ou non |
| `tokens.enabled` | oui | lit les tokens des sessions Claude des workers, par SSH sur les serveurs appairés |

## Développement

```sh
orca plugin test .
orca plugin validate .
orca plugin dev reload .
```

`src/worker.ts` collecte via la CLI Orca, `src/ui.js` dessine le panneau et la page, `src/protocol.ts` est leur contrat. `src/vendor/` contient elk (licence jointe) et cytoscape.
