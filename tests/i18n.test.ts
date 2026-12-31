import { afterEach, describe, expect, it } from 'vitest';
import { chooseLanguage, said, setLanguage, t } from '../src/ui/i18n';

afterEach(() => setLanguage('en'));

describe('one language per screen', () => {
  it('goes by the address, then by the last choice, then by the browser', () => {
    expect(chooseLanguage('fr', 'en', ['en'])).toBe('fr');
    expect(chooseLanguage(null, 'fr', ['en'])).toBe('fr');
    expect(chooseLanguage('xx', null, ['fr-CA', 'en'])).toBe('fr');
    expect(chooseLanguage(null, null, ['en-GB', 'fr'])).toBe('en');
    // The first one we have, not the first one
    expect(chooseLanguage(null, null, ['de-DE', 'fr', 'en'])).toBe('fr');
    expect(chooseLanguage(null, null, ['ja'])).toBe('en');
    expect(chooseLanguage(null, null, [])).toBe('en');
  });

  it('puts values into both languages', () => {
    const line = () => t('Start in {n} s — get ready', { n: 7 });
    expect(line()).toBe('Start in 7 s — get ready');
    setLanguage('fr');
    expect(line()).toBe('Départ dans 7 s — préparez-vous');
    expect(t('{name} (you)', { name: '{n}' })).toBe('{n} (vous)');
  });

  it('recognises what the game says with something inserted', () => {
    expect(said('Rear left tyre burst')).toBe('Rear left tyre burst');
    expect(said('Véhicule réparé et remis en piste')).toBe('Car repaired and back on the track');
    setLanguage('fr');
    expect(said('Rear left tyre burst')).toBe('Pneu éclaté : Arrière gauche');
    expect(said('3 wheels torn off. Repair to drive on')).toBe('3 roues arrachées. Réparez pour repartir');
    expect(said('Motion blur off')).toBe('Flou de mouvement : non');
    expect(said('Véhicule réparé et remis en piste')).toBe('Voiture réparée et remise en piste');
    expect(said('Rue de Rivoli')).toBe('Rue de Rivoli');
    expect(t('Building the streets')).toBe('Construction des rues');
  });
});
