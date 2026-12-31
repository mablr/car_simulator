/**
 * One language for everything on the screen. The words in the code are the English ones; whoever reads French gets
 * them from here. `t` only takes what has a translation, so that nothing is forgotten; `said` is for texts that come
 * from elsewhere and passes on what it does not know.
 */
export type Language = 'en' | 'fr';

const STORE = 'car-simulator-lang';

const FRENCH = {
  // The start page
  Map: 'Carte', Car: 'Voiture', Graphics: 'Graphismes', Drive: 'Conduire', 'Add a map': 'Ajouter une carte', '.carmap file': 'Fichier .carmap',
  Low: 'Basse', High: 'Haute',
  'Multiplayer': 'Multijoueur',
  'Online': 'En ligne',
  '{n} online': '{n} en ligne',
  'Recommended on phones for smooth 60 FPS.': 'Conseillée sur téléphone, pour rester fluide.',
  'Sharper textures and shadows; best on newer devices.': 'Textures et ombres plus fines ; pour appareils récents.',
  'Checking the map…': 'Vérification de la carte…',
  'This file could not be read.': 'Ce fichier est illisible.',
  Paris: 'Paris', 'Rio de Janeiro': 'Rio de Janeiro', 'Gravel stage, Fafe': 'Spéciale sur terre, Fafe', 'Ardennes, Belgium': 'Ardennes, Belgique',
  'Room to crash': 'De quoi se crasher', 'Test track': "Piste d'essai",

  // Turning the phone
  'Go landscape': 'Passer en horizontal',
  'Turn your phone': 'Tournez votre téléphone',
  'This game is played sideways only.': "Ce jeu se joue uniquement à l'horizontale.",
  'If the screen stays upright, switch off the rotation lock.': "Si l'écran reste vertical, désactivez le verrouillage d'orientation.",

  // Touch controls
  Buttons: 'Boutons', Slide: 'Glisser', Tilt: 'Inclinaison',
  'Steer with the arrows on the left, go and brake on the right.': 'Dirigez avec les flèches à gauche, accélérez et freinez à droite.',
  'Slide your left thumb to steer, go and brake on the right.': 'Glissez le pouce gauche pour diriger, accélérez et freinez à droite.',
  'Turn the device like a steering wheel. Go on the right, brake on the left.': "Tournez l'appareil comme un volant. Accélérez à droite, freinez à gauche.",
  'Tap the screen to turn on tilt steering': "Touchez l'écran pour diriger en inclinant",
  'Tilt needs access to motion. Steering by buttons instead': "L'inclinaison demande l'accès aux mouvements. Direction par boutons",
  'This device does not report tilt. Steering by buttons instead': 'Cet appareil ne mesure pas son inclinaison. Direction par boutons',
  'Change camera': 'Changer de caméra', Cam: 'Cam', Restart: 'Recommencer', 'Center tilt': "Recentrer l'inclinaison",
  'Hand&shy;brake': 'Frein à main', 'Brake and reverse': 'Freiner et reculer', Accelerate: 'Accélérer',

  // Driving
  'Front left': 'Avant gauche', 'Front right': 'Avant droit', 'Rear left': 'Arrière gauche', 'Rear right': 'Arrière droit',
  'Driving aids': 'Aides à la conduite', 'Sound and display': 'Son et affichage',
  'Back behind the car': 'Revenir derrière la voiture', 'Enlarge the map': 'Agrandir la carte', 'Close the map': 'Fermer la carte', 'Go here': 'Aller ici',
  'Tyres and suspension': 'Pneus et suspension', Load: 'Charge', Travel: 'Débattement', Slip: 'Glissement', 'Tread, core': 'Gomme, cœur', Worn: 'Usure',
  Forward: 'Longitudinal', Lateral: 'Latéral', 'Body roll': 'Roulis', Pitch: 'Tangage', 'Drift angle': 'Angle de dérive', 'G-force': 'Accélérations',
  'Engine torque and power curves with the current operating point': 'Courbes de couple et de puissance du moteur, avec le point actuel',
  Torque: 'Couple', Power: 'Puissance', '{n} rpm': '{n} tr/min',
  Damage: 'Dégâts', Bodywork: 'Carrosserie', Engine: 'Moteur', Cooling: 'Refroidissement', Suspension: 'Suspension', Tyres: 'Pneus',
  'Repair car': 'Réparer la voiture',
  Maps: 'Cartes', Settings: 'Réglages', Controls: 'Commandes', 'Close the menu': 'Fermer le menu',
  'A <b>.carmap</b> file from your device. It stays in this browser.': 'Un fichier <b>.carmap</b> de votre appareil. Il reste dans ce navigateur.',
  'Copy for your AI agent': 'Copier pour votre agent IA',
  'Create a map with AI': "Créer une carte avec l'IA",
  'Name a place. Paste the instructions into an AI agent that can browse and run code, then add the file it makes.': "Nommez un lieu. Collez les instructions dans un agent IA qui sait naviguer et exécuter du code, puis ajoutez le fichier qu'il produit.",
  Place: 'Lieu', 'Town, area or address': 'Ville, quartier ou adresse', 'Copy instructions': 'Copier les instructions', 'Read them first': "Les lire d'abord",
  Steering: 'Direction', Time: 'Heure', Weather: 'Météo', Camera: 'Caméra', Driving: 'Conduite', View: 'Vue', Telemetry: 'Télémétrie', Menu: 'Menu',
  Day: 'Jour', 'Golden hour': 'Heure dorée', Dusk: 'Crépuscule', Night: 'Nuit',
  Clear: 'Dégagé', Mist: 'Brume', Rain: 'Pluie', Storm: 'Orage',
  Behind: 'Derrière', Cockpit: 'Habitacle', Bonnet: 'Capot', 'Front wheel': 'Roue avant',
  Reverse: 'Marche arrière', 'Hold brake when stopped': "Garder le frein à l'arrêt", 'Look around': 'Regarder autour', 'Drag the view': 'Glisser la vue',
  Zoom: 'Zoom', 'Pinch the view': 'Pincer la vue', 'Go somewhere': 'Aller quelque part', 'Open the map, tap a place': 'Ouvrir la carte, toucher un lieu',
  'Accelerate, brake': 'Accélérer, freiner', Steer: 'Tourner', Handbrake: 'Frein à main', Space: 'Espace', 'Shift down, up': 'Rétrograder, monter',
  'Look around, zoom': 'Regarder autour, zoomer', 'Drag, scroll': 'Glisser, défiler', 'Large map, click to go there': 'Grande carte, cliquer pour y aller',
  '{a} or {b}': '{a} ou {b}',
  Minimap: 'Minicarte', Manual: 'Manuel', Auto: 'Auto',
  'Main menu': 'Menu principal', 'Back to start': 'Retour au départ',
  '{what} on': '{what} : oui', '{what} off': '{what} : non',
  'Automatic gearbox': 'Boîte automatique', 'Traction and stability': 'Motricité et stabilité', ABS: 'ABS', Sound: 'Son', 'Tyre force arrows': 'Flèches des forces des pneus',
  'Head movement': 'Mouvements de tête', 'Motion blur': 'Flou de mouvement', Bloom: 'Halo lumineux', 'Full screen': 'Plein écran',
  'Wheel link copied': 'Lien du volant copié', 'Could not copy link': "Le lien n'a pas pu être copié",
  'Drive with the arrow keys. Drag to look around. {key} for the menu.': 'Conduisez avec les flèches. Glissez pour regarder autour. {key} pour le menu.',
  'Remove from this browser': 'Retirer de ce navigateur', 'Remove {name} from this browser': 'Retirer {name} de ce navigateur',
  'The map could not be built': "La carte n'a pas pu être construite", 'The file is larger than 60 MB': 'Le fichier dépasse 60 Mo', 'The start is not on a street': "Le départ n'est pas sur une rue",
  'Building the map…': 'Construction de la carte…',
  'Copied. Paste it into your AI agent': 'Copié. Collez-le dans votre agent IA',
  'Could not copy. Open the instructions and copy them by hand': 'Copie impossible. Ouvrez les instructions et copiez-les à la main',
  'Camera: {view}': 'Caméra : {view}', 'No room for the car there': "Pas de place pour la voiture à cet endroit",
  'Torn off': 'Arrachée', Burst: 'Crevé', 'In the air': "En l'air", 'At limit': 'À la limite', Sliding: 'Glisse', Grip: 'Adhère', Stability: 'Stabilité',
  Intact: 'Intacte', 'Crushed {n} cm': 'Enfoncée de {n} cm', 'Crushed {n} cm, {off} off': 'Enfoncée de {n} cm, {off} en moins',
  Dead: 'Mort', 'Full power': 'Pleine puissance', '{n}% power': '{n} % de puissance',
  'Leaking, {heat}': 'Fuite, {heat}', '{n} burst': '{n} crevé(s)', Good: 'Bon état', '{n}% worn': 'Usés à {n} %',
  Straight: 'Droite', Bent: 'Tordue', 'Badly bent': 'Très tordue', '{n} wheel off': '{n} roue en moins', '{n} wheels off': '{n} roues en moins',
  'Last impact: {speed} km/h, {g} g': 'Dernier choc : {speed} km/h, {g} g', 'No impact yet': 'Aucun choc pour le moment',
  // While the map loads
  Loading: 'Chargement', 'Building the streets': 'Construction des rues', 'Starting the engine': 'Démarrage du moteur', 'The map could not be loaded.': "La carte n'a pas pu être chargée.",
  // What the game says while driving
  'Car repaired': 'Voiture réparée',
  'Car repaired and back on the track': 'Voiture réparée et remise en piste',
  '{n} tyres burst': '{n} pneus éclatés', '{where} tyre burst': 'Pneu éclaté : {where}',
  'Wheel torn off. Repair to drive on': 'Roue arrachée. Réparez pour repartir', '{n} wheels torn off. Repair to drive on': '{n} roues arrachées. Réparez pour repartir',
  'Into the water! Back to the start': "À l'eau ! Retour au départ",
  'Graphics paused — recovering…': 'Affichage interrompu, reprise en cours…', 'Graphics restored': 'Affichage rétabli',

  // The phone as a wheel, on the computer
  'Phone wheel': 'Volant sur téléphone', 'Use iPhone as wheel': 'Utiliser un iPhone comme volant', 'Retry iPhone wheel': "Réessayer le volant iPhone",
  'Copy link': 'Copier le lien', Disconnect: 'Déconnecter',
  'Reconnecting iPhone…': "Reconnexion de l'iPhone…", 'Reconnecting to iPhone… (or scan QR)': "Reconnexion à l'iPhone… (ou scannez le QR)",
  'Scan with iPhone Camera to steer': "Scannez avec l'appareil photo de l'iPhone pour conduire",
  'Connected ({mode})': 'Connecté ({mode})', 'Direct P2P': 'direct', Relay: 'Relais', Direct: 'Direct',
  'Phone wheel connected': 'Volant connecté', 'Phone wheel connected (Direct)': 'Volant connecté (direct)',
  'Phone wheel reconnected': 'Volant reconnecté', 'Phone wheel reconnected (Direct)': 'Volant reconnecté (direct)',
  'Phone disconnected': 'Téléphone déconnecté', 'Signaling connection lost': 'Liaison perdue',
  // And on the phone
  Wheel: 'Volant', 'iPhone Steering Wheel': 'Volant iPhone',
  'Hold your phone sideways like a steering wheel. Tip: keep iPhone Portrait Lock ON so the screen never flips while steering.':
    "Tenez votre téléphone à l'horizontale, comme un volant. Astuce : verrouillez l'iPhone en portrait pour que l'écran ne pivote pas en roulant.",
  'Tap to start steering': 'Touchez pour prendre le volant', 'Starting…': 'Démarrage…',
  'Shift down': 'Rétrograder', 'Shift up': 'Passer la vitesse', BRAKE: 'FREIN', GAS: 'GAZ', AUTO: 'AUTO', MANUAL: 'MANUEL', Center: 'Centrer', Reset: 'Départ',
  'Drag to steer (tilt sensor unavailable)': "Glissez pour diriger (capteur d'inclinaison indisponible)", 'Steering slider': 'Curseur de direction',
  'Connecting…': 'Connexion…', 'Reconnecting…': 'Reconnexion…', 'Pairing with desktop…': "Association avec l'ordinateur…",
  'Desktop reloading…': "L'ordinateur recharge la page…", 'Desktop closed the session': "Session fermée par l'ordinateur",
  'Unable to connect': 'Connexion impossible', 'Connection lost': 'Connexion perdue', Disconnected: 'Déconnecté', '{why} — tap to retry': '{why} — touchez pour réessayer',

  // Racing others: the lobby
  'Race already under way: it cannot be joined any more. You are in a new lobby instead.':
    'Course déjà en cours : impossible de la rejoindre. Vous avez été placé dans un nouveau salon.',
  'Spa-Francorchamps F1 Grand Prix lobby': 'Salon du Grand Prix F1 de Spa-Francorchamps',
  '← Home': '← Accueil', 'F1 Grand Prix': 'Grand Prix F1', '1 Lap': '1 tour', 'Public lobby': 'Salon public', 'Lobby {room}': 'Salon {room}', Close: 'Fermer',
  'Choice of Formula 1 car': 'Choix de la Formule 1', 'Choose your Formula 1 car': 'Choisissez votre Formule 1', '2023 season · top 5 constructors': 'Saison 2023 · Top 5 des constructeurs',
  'Lobby and start': 'Salon et lancement', Nickname: 'Pseudo', Driver: 'Pilote', 'Collisions between cars': 'Collisions entre F1',
  Public: 'Public', 'Private lobby': 'Salon privé', 'Code of the private lobby': 'Code du salon privé', Join: 'Rejoindre', 'Link copied!': 'Lien copié !',
  'Drivers here': 'Grille du salon', '{n} driver': '{n} pilote', '{n} drivers': '{n} pilotes', 'Top 5 lap records': 'Top 5 des records', 'Best lap': 'Meilleur tour',
  '{n} / {all} ready (50% needed)': '{n} / {all} prêts (50 % requis)', Ready: 'Prêt', 'Connecting to the server…': 'Connexion au serveur…',
  'Server offline': 'Serveur hors ligne', 'Not ready after all (Ready ✓)': 'Annuler (Prêt ✓)',
  Speed: 'Vitesse', Downforce: 'Appui', Traction: 'Motricité',
  'To the grid in {n} s…': 'Départ sur la grille dans {n} s…', 'To the grid…': 'Départ sur la grille…',
  'No record yet. Be the first!': 'Aucun record enregistré. Soyez le premier !', Offline: 'Hors ligne', 'Online · {n} ms': 'En ligne · {n} ms',
  'The multiplayer server cannot be reached.': 'Serveur multijoueur indisponible.', 'Waiting for drivers…': 'En attente des pilotes…',
  '{name} (you)': '{name} (vous)', 'Ready ✓': 'Prêt ✓', Waiting: 'En attente',
  // During the race
  'Connect an iPhone wheel': 'Connecter un volant iPhone', 'LIGHTS OUT! GO!': "C'EST PARTI !", 'Live F1 standings': 'Classement F1 en direct', Leave: 'Quitter', 'Really leave?': 'Confirmer ?',
  Sectors: 'Secteurs', 'Repair the car and put it back on the track (R)': 'Réparer la voiture et la remettre sur la piste (R)', 'Repair & reset': 'Réparer & Piste',
  'Reset ({n} s)': 'Piste ({n} s)', 'Starting lights…': 'Feux de départ…', 'Start in {n} s — get ready': 'Départ dans {n} s — préparez-vous',
  'Start in {n} s — connect your iPhone wheel': 'Départ dans {n} s — connectez votre volant iPhone',
  'Starting grid — {n}/{all} drivers ready…': 'Grille de départ — {n}/{all} pilotes prêts…',
  DONE: 'FINI', LEADER: 'LEADER', DNF: 'AB', 'The winner has crossed the line! The race ends in': 'Le vainqueur a franchi la ligne ! Fin de course dans',
  '{name} has crossed the line! The race ends in': '{name} a franchi la ligne ! Fin de course dans',
  'Finished P{pos} — {time} · Waiting for the others…': 'Arrivée P{pos} — {time} · En attente des autres pilotes…',
  WINNER: 'VAINQUEUR', 'Race over': 'Course terminée', Results: 'Tableau des scores', Pos: 'Pos', 'Formula 1 car': 'Formule 1', 'Time / gap': 'Temps / Écart',
  'Spa records (top 3)': 'Records Spa (top 3)', 'Back to the lobby': 'Retour au salon',
  'Connection lost. Your place is kept while we reconnect…': 'Connexion perdue. Votre place est gardée pendant la reconnexion…',
  'Back in the race': 'De retour dans la course',
  'The connection could not be restored in time. The race goes on without you.': "La connexion n'a pas pu être rétablie à temps. La course continue sans vous.",
} as const;

export type Text = keyof typeof FRENCH;
type Values = Record<string, string | number>;

/** What the address or the player asks for, otherwise what the browser is set to */
export function chooseLanguage(asked: string | null, saved: string | null, browser: readonly string[]): Language {
  for (const wish of [asked, saved]) if (wish === 'en' || wish === 'fr') return wish;
  // The first of the browser's languages that we have
  for (const wish of browser) {
    if (/^fr\b/i.test(wish)) return 'fr';
    if (/^en\b/i.test(wish)) return 'en';
  }
  return 'en';
}

let current: Language | undefined;

/** The language of the page. An `?lang=` in the address is remembered. */
export function language(): Language {
  if (current) return current;
  const asked = typeof location === 'undefined' ? null : new URLSearchParams(location.search ?? '').get('lang');
  let saved: string | null = null;
  try {
    if (asked === 'en' || asked === 'fr') localStorage.setItem(STORE, asked);
    saved = localStorage.getItem(STORE);
  } catch { /* private window */ }
  // Outside a browser (tests) there is nobody to ask
  const browser = typeof document === 'undefined' || typeof navigator === 'undefined' ? [] : navigator.languages ?? [];
  setLanguage(chooseLanguage(asked, saved, browser));
  return current!;
}

export function setLanguage(to: Language) {
  current = to;
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = to;
}

/** Still said in the other language by the game itself */
const FOREIGN: Record<string, Text> = { 'Véhicule réparé et remis en piste': 'Car repaired and back on the track' };

const fill = (text: string, values?: Values) => (values ? text.replace(/\{(\w+)\}/g, (whole, name) => String(values[name] ?? whole)) : text);

/** This text in the language of the page, with values in place of {names} */
export function t(text: Text, values?: Values): string {
  return fill(language() === 'fr' ? FRENCH[text] : text, values);
}

/** Texts with something inserted, as patterns to recognise them by: those that say the most first */
const FORMS = (Object.keys(FRENCH) as Text[]).filter((k) => k.includes('{')).sort((a, b) => b.length - a.length).map((key) => {
  const names: string[] = [];
  const pattern = key.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, name) => { names.push(name); return '(.+?)'; });
  return { key, names, pattern: new RegExp(`^${pattern}$`) };
});

/** A text made elsewhere, in the language of the page if it is one we know, otherwise as it is */
export function said(text: string): string {
  if (Object.prototype.hasOwnProperty.call(FOREIGN, text)) return t(FOREIGN[text]);
  if (language() === 'en') return text;
  if (Object.prototype.hasOwnProperty.call(FRENCH, text)) return FRENCH[text as Text];
  for (const { key, names, pattern } of FORMS) {
    const found = pattern.exec(text);
    if (found) return t(key, Object.fromEntries(names.map((n, i) => [n, said(found[i + 1])])));
  }
  return text;
}
