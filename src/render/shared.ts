import { AERIAL_UNIFORM } from './aerial';
import { BOUNCE_UNIFORMS } from './bounce';
import { CLIMATE } from './climate';
import { TREE_CLOSE, TREE_FOCUS, WIND_TIME } from './foliage';
import { HEADLIGHT } from './headlight';
import { PUDDLES } from './puddles';
import { STREET_UNIFORMS } from './reflections';
import { sameForAll } from './send';
import { PLAN } from './softShadows';
import { SHINING } from './weathered';

/** Weather, light, wind and mirrors: nearly every program asks for them, and they stay as they are while a picture is drawn */
export function shareWeather() {
  sameForAll(CLIMATE, HEADLIGHT, SHINING, PUDDLES as never, STREET_UNIFORMS, BOUNCE_UNIFORMS, { AERIAL_UNIFORM, PLAN: { value: PLAN }, WIND_TIME, TREE_FOCUS, TREE_CLOSE });
}
