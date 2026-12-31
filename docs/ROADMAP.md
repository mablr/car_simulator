# Feuille de route

État au 31 décembre 2026. Les mesures comparent cette version à la version `91b18ad` du 30 décembre, par paires, sur des machines **sans carte graphique**. La colonne « processeur » vaut pour de vraies machines ; le « dessin » vient d'un rendu logiciel, qui permet de comparer deux versions mais **pas** de prédire des images par seconde.

## Fait

- **Lumière** : ciel, soleil et brume tirés d'un même air physique ; nuages en volume et leurs ombres ; lumière renvoyée par le sol et les murs ; phares et lampadaires reflétés dans la route mouillée.
- **Eau** : vagues d'un spectre mesuré, flaques qui se vident sous les roues, murs d'eau, nuage d'aérosol des F1 selon la vitesse et l'aérodynamique de chaque voiture.
- **Terre** : boue, cailloux, sable et poussière arrachés selon le pneu, le sol et la vitesse ; carrosserie et pneus qui se salissent et se nettoient.
- **Voitures** : peinture mesurée, cockpits avec rétroviseurs, essuie-glaces et instruments éclairés, dégâts avec de vrais morceaux.
- **Décor** : arbres tous différents, façades en relief avec pièces et vitrines, public modelé, herbe de plusieurs sortes.
- **Chocs** : tout ce dont un choc a besoin est préparé pendant le chargement. Plus aucun shader n'est construit au moment du choc ; la pire image va de 11 à 57 ms selon le cas, contre 30 à 503 ms.

## Mesures, graphismes « High »

| Carte | Processeur | Dessin (logiciel) |
|---|---|---|
| Portugal, sec | ×1,40 plus rapide | ×0,77, plus lent |
| Portugal, pluie | ×0,95 à ×0,99, un peu plus lent | ×0,47, plus lent |
| Spa, sec | ×1,08 à ×1,34 | ×1,07 |
| Spa, pluie | ×1,04 à ×1,38 | ×0,82, plus lent |

Ce tableau date de la livraison du 31 décembre au matin. Depuis, les blocs d'un même matériau sont dessinés en une fois et la profondeur des grandes surfaces proches est écrite avant de peindre. Gain par rapport à cette livraison :

| Carte | Processeur | Dessin (logiciel) |
|---|---|---|
| Paris, sec | ×1,23 | ×1,18 |
| Spa, sec | ×1,21 | ×1,12 |
| Portugal, pluie | ×1,04, dans le bruit de mesure | ×1,01, avec plus de boue à l'écran |

Copacabana, la piste d'essai et « Low » restent à mesurer.

## À faire

### Vitesse

- Dessin sous la pluie : trouver ce qui coûte (route mouillée, miroir des flaques, boue, nuage, herbe) et le ramener sous la version de départ.
- Première pluie et changement d'heure : une image peut bloquer 2 à 4 s en rendu logiciel.
- Chargement en « Low » : environ 10 s de plus au Portugal et à Copacabana en rendu logiciel.
- Mesurer sur de vraies cartes graphiques et de vrais téléphones.

### Image

- Boue : des gerbes encore plus massives, avec des bords doux et déchirés.
- Intérieur de la Quattro trop sombre sous la pluie ; console de l'A110 trop claire.

### Conduite

- Après un saut, des débris peuvent entrer de quelques centimètres dans la voiture.

### Code

- `startGame()` assemble encore le jeu en une fonction de 450 lignes ; la course, le volant, la boucle et les chocs ont chacun leur fichier dans `src/run`.
- Le fichier principal du jeu dépasse 1 Mo.

## Choix technique : rester sur WebGL2

Three.js ne prend en charge ni `ShaderMaterial` ni `onBeforeCompile` avec WebGPU, et tout le rendu du jeu en dépend. Ce serait une réécriture de plusieurs mois. On y reviendra quand le ticket three.js nº 30560 sera fermé.
