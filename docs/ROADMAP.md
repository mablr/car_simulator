# Feuille de route : deux fois plus rapide, et bien plus beau

État des lieux du 30 décembre 2026, tiré d'un audit du code (sept domaines, constats relus une seconde fois pour tenter de les réfuter) et de mesures.

## Où passe le temps aujourd'hui

Mesuré avec `npm run bench`, graphismes « High », 960 × 540, avant toute modification. La machine n'a pas de carte graphique : la colonne « dessin » vient d'un rendu logiciel. Elle permet de comparer deux versions, **pas** de prédire des images par seconde.

| Carte | Appels de dessin | Triangles | Processeur, ms | dont simulation | Dessin (logiciel), ms |
|---|---:|---:|---:|---:|---:|
| Paris | 564 | 1 153 000 | 17,0 | 0,4 | 1073 |
| Spa | 312 | 1 034 000 | 12,4 | 0,3 | 951 |
| Portugal | 368 | 1 104 000 | 11,4 | 0,3 | 733 |
| Copacabana | 644 | 3 107 000 | 17,2 | 0,4 | 1304 |
| Piste d'essai | 310 | 338 000 | 8,5 | 0,2 | 473 |

Ce que cela dit :

- **Les pixels coûtent le plus cher.** Un pixel de sol calcule 16 à 26 bruits procéduraux, sur deux couches qui font le même travail, puis lit 12 à 24 fois les ombres. La conversion en couleurs d'écran est refaite pour chaque fragment, même caché ensuite.
- **À Paris, le reflet dans la Seine redessine 199 objets à chaque image**, même quand l'eau n'est pas visible.
- **La physique est presque gratuite** (0,2 à 0,4 ms). Il y a de la place pour l'enrichir.
- **La résolution adaptative ne fait rien sur un écran ordinaire** (densité 1), et ailleurs elle vise 53 images/s, jamais 120 ou 144.

## Choix technique : rester sur WebGL2

Three.js ne prend en charge ni `ShaderMaterial` ni `onBeforeCompile` avec WebGPU. Le jeu en compte 22 et 23, plus des modifications globales des shaders : ce serait une réécriture de plusieurs mois, pour un moteur aujourd'hui plus lent côté processeur (ticket three.js nº 30560). On y reviendra quand ce ticket sera fermé.

## Chantiers

Chaque chantier est terminé quand son critère est mesuré, pas quand le code est écrit.

### 1. Vitesse

| Quoi | Critère |
|---|---|
| Bruits procéduraux remplacés par une texture précalculée, une seule couche de détail | Dessin nettement plus court à résolution égale |
| Une seule conversion en couleurs d'écran, à la fin | Aucun matériau ne fait plus le tone mapping sur « High » |
| Reflet dans l'eau seulement si l'eau est visible, sans herbe ni pluie, une image sur deux | 0 appel « water mirror » dans les rues de Paris |
| Résolution interne séparée de l'écran, pilotée par le temps réel et la fréquence de l'écran, avec agrandissement de qualité | Fonctionne à densité 1, vise 60 à 240 Hz |
| Spectateurs, bordures et grillages de Spa découpés par secteur, avec niveaux de détail | Moins de 600 000 triangles à Spa |
| Arbres : une seule sélection par image, ombres de contact limitées aux arbres proches | Moins d'envois à la carte |

### 2. Lumière et image

- Image en haute dynamique (HDR) : halos, éblouissement et reflets gardent leur vraie intensité.
- Occlusion ambiante, pour que voitures, murs et trottoirs soient posés au sol.
- Exposition automatique, brume mélangée en lumière linéaire.
- Reflets des phares et lampadaires sur route mouillée ; filtrage du scintillement des surfaces brillantes.
- Peinture : correction de l'indice de réfraction, suppression de la lueur ajoutée la nuit.
- La voiture se reflète dans l'eau.

### 3. Variation systématique

- Un seul générateur aléatoire à graine, partagé par le monde et les shaders : varié d'un endroit à l'autre, identique d'un chargement à l'autre.
- Pavage hexagonal des surfaces irrégulières, pour supprimer la répétition des photos.
- Plusieurs silhouettes par essence d'arbre, au lieu d'une.
- Façades, vitrines et véhicules garés : usure, saleté et détails propres à chacun.

### 4. Conduite et projections

- Pas de temps calé sur l'image : aujourd'hui la voiture avance de 6 ou 7 ms par image à 144 Hz, ce qui se voit.
- Contrôle de stabilité qui connaît la pluie et la bonne inertie ; effet gyroscopique des roues ; freins qui chauffent ; pincement ; effet de sol lié à la garde au sol.
- Route avec un relief réaliste (ISO 8608) au lieu d'un asphalte parfaitement lisse.
- Sol meuble : enfoncement et résistance (Bekker-Wong), limite de traction (Janosi-Hanamoto). Aquaplanage par roue, selon la vitesse et l'eau.
- Cailloux et mottes calculés par la carte graphique, bien plus nombreux, qui retombent et rebondissent.
- **Carrosserie qui se salit et se mouille** : poussière, boue, eau. Rien n'existe aujourd'hui.

### 5. Dettes

- `startGame()` est une seule fonction de 1 220 lignes.
- `rb19Model.ts` et `f12023Models.ts` ont environ 1 400 lignes en commun.
- Chaque F1 adverse crée ses propres textures (environ 44 Mo) et ne les libère pas en partant.
- Le jeu tient en un seul fichier de 1,5 Mo, toutes cartes et voitures comprises.
- Un test dépend de délais de 30 ms et échoue sous charge. Les tests de shaders cherchent des mots dans le texte sans jamais compiler.
- Les textures sont servies « immuables un an » sans version dans leur nom : les joueurs du serveur Node garderaient les anciennes.
- Anglais et français se mélangent à l'écran.

## Plus tard

Textures compressées (KTX2) en tableaux, imposteurs octaédriques pour les arbres lointains, anti-crénelage temporel, réflexions en espace écran, tampon de profondeur inversé, géométrie des cartes préparée à la compilation.
