import * as THREE from 'three';

/**
 * How headlamps spread their light. Dipped, they end in a sharp line a little below the lamps, which climbs by 15 degrees
 * on the side of the kerb so that signs are lit and nobody coming the other way is; below it a bright patch far out, and
 * less towards the front of the car. After the points that ECE regulation 112 measures on a wall.
 */
export const HEADLIGHT = {
  /** rgb: colour of the light. w: how far the high beams are on, 0..1 */
  uBeamKind: { value: new THREE.Vector4(1, 0.95, 0.88, 0) },
};

/** Half of the way between the two lamps, m */
const HALF = 0.6;

export const HEADLIGHT_GLSL = /* glsl */ `
#ifndef HEADLIGHT
#define HEADLIGHT
uniform vec4 uBeamKind;
/** One lamp, as strong as it gets: 1. side: to the left, high: up, both over the way ahead */
float headLobe( float side, float high ) {
	float line = - 0.011 + clamp( - side * 0.268, 0.0, 0.05 ), below = line - high;
	// Not quite sharp, or it would look drawn. A little light strays above it.
	float cut = smoothstep( - 0.006, 0.007, below );
	float wide = side * side;
	float deep = max( below, 0.0 );
	float dipped = cut * ( exp( - ( side + 0.035 ) * ( side + 0.035 ) * 42.0 - ( deep - 0.014 ) * ( deep - 0.014 ) * 900.0 )
		+ 0.34 * exp( - wide * 7.0 - deep * 9.0 ) + 0.075 * exp( - wide * 1.6 - deep * 1.8 ) ) + 0.006 * exp( - wide * 1.5 - high * high * 6.0 );
	if ( uBeamKind.w <= 0.0 ) return dipped;
	return dipped + uBeamKind.w * ( 1.25 * exp( - wide * 34.0 - high * high * 260.0 ) + 0.3 * exp( - wide * 5.0 - high * high * 40.0 ) );
}
/** Light of both on something that faces them. own: from the middle between them, x to the left, z ahead, m */
vec3 headLight( vec3 own ) {
	float inv = 1.0 / own.z, high = own.y * inv;
	float both = 0.0;
	for ( int i = 0; i < 2; i ++ ) both += headLobe( ( own.x + ( i == 0 ? - ${HALF.toFixed(2)} : ${HALF.toFixed(2)} ) ) * inv, high );
	return uBeamKind.rgb * ( both * 1900.0 / ( 12.0 + dot( own, own ) ) * smoothstep( 0.35, 1.1, own.z ) * smoothstep( 170.0, 110.0, own.z ) );
}
/**
 * How much stronger than plain white something is that throws light back to where it comes from. @param kind 1: glass beads in
 * paint, 2: prisms on a sign. @param toEye, toLamp from the spot
 */
float headBack( float kind, vec3 toEye, vec3 toLamp ) {
	// The eye sits above and behind the lamps, so it only gets the edge of what returns
	float apart = length( cross( normalize( toEye ), normalize( toLamp ) ) );
	return kind > 1.5 ? 700.0 / ( 1.0 + apart * apart * 32000.0 ) : 1.1 / ( 1.0 + apart * apart * 800.0 );
}
#endif
`;
