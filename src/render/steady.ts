import * as THREE from 'three';
import { MOVED } from './movers';
import { overwrite, type Pass, type Sight, SIGHT, smallTarget } from './pass';

/** Of a sequence that fills a dot evenly however early one stops (Halton) */
const spread = (i: number, base: number) => {
  let f = 1, sum = 0;
  for (; i > 0; i = Math.floor(i / base)) sum += (f /= base) * (i % base);
  return sum;
};

/**
 * Builds the picture up over time. Each frame is drawn with about half the dots the screen has, a little beside where the
 * one before was drawn, and falls between the dots gathered so far.
 *
 * What was there a moment ago is found again from the depth, and from what it belongs to (see `Movers`). If it has changed since, by shadows, leaves or cars, it lies
 * outside of the colours that surround the dot now, and is pulled back to them.
 * After Karis, "High quality temporal supersampling", 2014, and Salvi, "An excursion in temporal supersampling", 2016.
 *
 * Where the picture stands still this comes about as close to the truth as all dots of the screen with four looks at each
 * edge. Where it runs past it does not: moving the past by parts of dots again and again blurs it, so there most is taken
 * from the new picture, and that is no better than drawing the small one larger along its edges.
 *
 * Each dot of the screen costs 9 looks at the new picture, 9 at its depth, 1 at what it shows and 5 at the last one.
 */
export class Steady {
  /** The finished light, as many dots as the screen */
  private readonly sheets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly blend: Pass;
  private turn = 0;
  private fresh = true;
  /** How far this picture is drawn beside where it should be, dots */
  readonly aside = new THREE.Vector2();

  constructor(sight: Sight, moved: Record<string, THREE.IUniform>) {
    // Eleven bits would leave bands where the same light is mixed again and again
    const sheet = () => smallTarget({ minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.sheets = [sheet(), sheet()];
    this.blend = overwrite('Steady', { ...sight, ...moved, uNow: { value: null }, uPast: { value: null }, uAside: { value: this.aside }, uFresh: { value: true } }, /* glsl */ `
varying vec2 vAt;
uniform sampler2D uNow, uPast;
uniform vec2 uAside;
uniform bool uFresh;
${SIGHT}
${MOVED}
// Light and two shades: the box around the neighbours is smaller there
vec3 split( vec3 c ) { return vec3( 0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, - 0.25 * c.r + 0.5 * c.g - 0.25 * c.b ); }
vec3 whole( vec3 c ) { return vec3( c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z ); }
/**
 * Sixteen dots with five looks (Jimenez 2016, without the corners). Each time the past is moved by a part of a dot it
 * gets softer, some dozen times over; a cubic a little tighter than Catmull and Rom's makes up for it.
 */
vec4 past( vec2 uv ) {
	vec2 size = vec2( textureSize( uPast, 0 ) ), at = uv * size, mid = floor( at - 0.5 ) + 0.5, f = at - mid;
	vec2 g = 1.0 - f, w0 = - TIGHT * f * g * g, w3 = - TIGHT * f * f * g;
	vec2 w1 = 1.0 + f * f * ( ( 2.0 - TIGHT ) * f - 3.0 + TIGHT ), w2 = 1.0 - w0 - w1 - w3, w12 = w1 + w2;
	vec2 p0 = ( mid - 1.0 ) / size, p3 = ( mid + 2.0 ) / size, p12 = ( mid + w2 / w12 ) / size;
	vec4 c = textureLod( uPast, p12, 0.0 );
	vec4 sum = vec4( textureLod( uPast, vec2( p12.x, p0.y ), 0.0 ).rgb, 1.0 ) * ( w12.x * w0.y )
		+ vec4( textureLod( uPast, vec2( p0.x, p12.y ), 0.0 ).rgb, 1.0 ) * ( w0.x * w12.y )
		+ vec4( c.rgb, 1.0 ) * ( w12.x * w12.y )
		+ vec4( textureLod( uPast, vec2( p3.x, p12.y ), 0.0 ).rgb, 1.0 ) * ( w3.x * w12.y )
		+ vec4( textureLod( uPast, vec2( p12.x, p3.y ), 0.0 ).rgb, 1.0 ) * ( w12.x * w3.y );
	return vec4( max( sum.rgb / sum.a, vec3( 0.0 ) ), c.a );
}
void main() {
	ivec2 size = textureSize( uNow, 0 );
	vec2 inner = vec2( size ), at = vAt * inner + uAside;
	ivec2 mid = clamp( ivec2( floor( at ) ), ivec2( 0 ), size - 1 );
	// Dots of the screen for each of the picture
	float larger = float( textureSize( uPast, 0 ).y ) / inner.y;
	vec3 sum = vec3( 0.0 ), sharp = vec3( 0.0 ), mean = vec3( 0.0 ), mean2 = vec3( 0.0 ), least = vec3( 1e3 ), most = vec3( - 1e3 );
	float all = 0.0, whole1 = 0.0, best = 0.0, depth = 1.0, plane = 0.0, bend = 0.0, bendY = 0.0, tilt = 0.0, tiltY = 0.0;
	vec2 front = vAt;
	ivec2 where = mid;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		ivec2 i = clamp( mid + ivec2( x, y ), ivec2( 0 ), size - 1 );
		vec3 c = split( texelFetch( uNow, i, 0 ).rgb );
		vec2 off = vec2( mid + ivec2( x, y ) ) + 0.5 - at;
		// One over the distance is even across any flat thing, so in between it can be told exactly
		float d = texelFetch( uDepth, i, 0 ).r;
		plane += d * max( 1.0 - abs( off.x ), 0.0 ) * max( 1.0 - abs( off.y ), 0.0 );
		if ( y == 0 ) { bend += d * ( x == 0 ? - 2.0 : 1.0 ); tilt += d * float( x ); }
		if ( x == 0 ) { bendY += d * ( y == 0 ? - 2.0 : 1.0 ); tiltY += d * float( y ); }
		// At an edge the thing in front decides, or its rim would stay behind
		if ( d < depth ) { depth = d; front = ( vec2( i ) + 0.5 - uAside ) / inner; where = i; }
		// All there is to know from this picture alone (Lanczos, as in FidelityFX)
		float r2 = min( dot( off, off ), 4.0 ), k = 0.4 * r2 - 1.0, l = 0.25 * r2 - 1.0, z = ( 1.5625 * k * k - 0.5625 ) * l * l;
		sharp += c * z;
		whole1 += z;
		// and what of it lies right at this dot of the screen
		off *= larger;
		float w = exp( - KERNEL * dot( off, off ) );
		sum += c * w;
		all += w;
		best = max( best, w );
		mean += c;
		mean2 += c * c;
		least = min( least, c );
		most = max( most, c );
	}
	vec3 alone = clamp( sharp / whole1, least, most ), now = clamp( sum / max( all, 1e-4 ), least, most );
	float deep = away( texelFetch( uDepth, mid, 0 ).r );
	gl_FragColor = vec4( whole( alone ), min( deep, 6e4 ) );
	if ( uFresh ) return;
	if ( abs( bend ) + abs( bendY ) < 0.5 * ( abs( tilt ) + abs( tiltY ) ) + 1e-6 ) { depth = plane; front = vAt; where = mid; }
	vec4 clip = vec4( vec3( front, depth ) * 2.0 - 1.0, 1.0 );
	vec4 was = before( clip, tagHere( where ) );
	vec2 way = was.w > 0.0 ? ( clip.xy - was.xy / was.w ) * 0.5 : vec2( 9.0 ), uv = vAt - way;
	if ( min( uv.x, uv.y ) < 0.0 || max( uv.x, uv.y ) > 1.0 ) return;
	vec4 old = past( uv );
	float dots = length( way * vec2( textureSize( uPast, 0 ) ) );
	// How far the colours around may be left: more where all stands still, so that thin things need not be seen in every picture
	float moved = clamp( dots * 0.5, 0.0, 1.0 );
	mean /= 9.0;
	vec3 slack = sqrt( max( mean2 / 9.0 - mean * mean, 0.0 ) ) * mix( SLACK_STILL, SLACK_MOVED, moved ) + 0.0015;
	vec3 hist = split( old.rgb ), low = max( mean - slack, least - slack * 0.25 ), high = min( mean + slack, most + slack * 0.25 ), centre = 0.5 * ( low + high );
	vec3 half1 = max( 0.5 * ( high - low ), vec3( 1e-4 ) ), out1 = ( hist - centre ) / half1;
	float beyond = max( max( abs( out1.x ), abs( out1.y ) ), abs( out1.z ) );
	if ( beyond > 1.0 ) hist = centre + ( hist - centre ) / beyond;
	// Something else stood there before
	float uncovered = smoothstep( 0.1, 0.3, 1.0 - old.a / max( was.w * away( depth ), 0.1 ) ) * step( deep, 5e3 );
	float much = mix( mix( SHARE_STILL * best, SHARE_MOVED, moved ), 1.0, uncovered );
	now = mix( now, alone, max( moved, uncovered ) );
	// Seldom looked at, a dot would creep behind; a dot that is just hit needs little else
	gl_FragColor.rgb = max( whole( mix( hist, now, much ) ), vec3( 0.0 ) );
}`);
    this.blend.material.defines = { KERNEL: '2.2', TIGHT: '0.6', SHARE_STILL: '0.12', SHARE_MOVED: '0.35', SLACK_STILL: '1.6', SLACK_MOVED: '0.8' };
  }

  get picture() { return this.sheets[0]; }

  setSize(w: number, h: number) {
    if (this.picture.width === w && this.picture.height === h) return;
    for (const s of this.sheets) s.setSize(w, h);
    this.forget();
  }

  /** The camera has jumped: nothing of the past is of any use */
  forget() { this.fresh = true; }

  /** Pushes the camera aside by a part of a dot of the picture. @returns the number of the picture */
  nudge(camera: THREE.PerspectiveCamera, w: number, h: number) {
    const many = Math.max(8, Math.ceil((8 * this.picture.width) / w * (this.picture.height / h)));
    this.turn = (this.turn + 1) % (many * 64);
    const i = (this.turn % many) + 1;
    this.aside.set(spread(i, 2) - 0.5, spread(i, 3) - 0.5);
    const e = camera.projectionMatrix.elements;
    e[8] = -(2 * this.aside.x) / w;
    e[9] = -(2 * this.aside.y) / h;
    return this.turn;
  }

  run(renderer: THREE.WebGLRenderer, now: THREE.Texture) {
    const { sheets, blend } = this, u = blend.material.uniforms;
    u.uNow.value = now;
    u.uPast.value = sheets[0].texture;
    u.uFresh.value = this.fresh;
    blend.run(renderer, sheets[1]);
    sheets.reverse();
    this.fresh = false;
    return this.picture;
  }

  dispose() {
    for (const s of this.sheets) s.dispose();
    this.blend.dispose();
  }
}
