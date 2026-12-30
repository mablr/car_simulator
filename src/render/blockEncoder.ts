/**
 * Packs pictures into the blocks graphics cards read natively: BC7 on computers, ASTC on phones and tablets.
 * A block of 4x4 texels takes 16 bytes in place of 64, and stays that small in the card's memory and caches.
 * The card does the packing itself: one pixel drawn per block, on a sheet of whole numbers that is read back.
 * It also makes the smaller copies (mipmaps), which must be right before they are packed.
 *
 * Written from the published formats (Khronos Data Format Specification, chapters BPTC and ASTC); no code was copied.
 */

export type Blocks = 'bc7' | 'astc';

/**
 * What a picture holds, which decides how its smaller copies are made.
 * colour: light is averaged, not its sRGB code. data: plain averages.
 * relief: slopes in red and green, roughness in blue; bumps too small to see in a smaller copy turn into roughness there.
 * cover: how much of the texel a leaf covers in green, so that far trees do not thin out.
 */
export type Holds = 'colour' | 'data' | 'relief' | 'cover';

export interface Packing {
  blocks: Blocks;
  holds: Holds;
  /** Pairs of regions to try in a block with two sorts of texel, up to 64. More is slower and a little better */
  pairs?: number;
  /** The picture comes with its top row first: turn it over */
  flip?: boolean;
}

export interface Level { data: Uint8Array; width: number; height: number }
export interface Packed {
  levels: Level[];
  /** Average of the full picture: linear light for a colour, else the plain values */
  mean: [number, number, number, number];
}

/** Which of the 16 texels are in the second region, for each of the 64 pairs of regions a BC7 block can choose from */
export const PAIRS = [
  0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80, 0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000,
  0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce, 0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0, 0x718e, 0x399c,
  0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a, 0x73ce, 0x13c8, 0x324c, 0x3bdc, 0x6996, 0xc33c, 0x9966, 0x0660,
  0x0272, 0x04e4, 0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c, 0x9336, 0x9cc6, 0x817e, 0xe718, 0xccf0, 0x0fcc, 0x7744, 0xee22,
];
/** The texel of the second region whose index is stored one bit short */
export const ANCHORS = [
  15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 2, 8, 2, 2, 8, 8, 15, 2, 8, 2, 2, 8, 8, 2, 2,
  15, 15, 6, 8, 2, 8, 15, 15, 2, 8, 2, 2, 2, 15, 15, 6, 6, 2, 6, 8, 15, 15, 2, 2, 15, 15, 15, 15, 15, 2, 2, 15,
];

/** How many ever smaller copies a picture has, itself included */
export const levelsOf = (width: number, height: number) => Math.floor(Math.log2(Math.max(width, height))) + 1;

/** Bytes a picture takes with all its copies, `per` bytes for a texel; blocks are always whole */
export function weightOf(width: number, height: number, packed: boolean) {
  let sum = 0;
  for (let i = levelsOf(width, height) - 1; i >= 0; i--) {
    const w = Math.max(1, width >> i), h = Math.max(1, height >> i);
    sum += packed ? Math.ceil(w / 4) * Math.ceil(h / 4) * 16 : w * h * 4;
  }
  return sum;
}

const VERTEX = `#version 300 es
void main() { gl_Position = vec4( gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0 ); }`;

/** Slope, its square and the squared width of the shine, which may be averaged, unlike the length of a normal or a roughness */
const MOMENTS = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSource;
out vec4 o;
void main() {
	vec4 c = texelFetch( uSource, ivec2( gl_FragCoord.xy ), 0 );
	vec2 s = c.xy * 2.0 - 1.0;
	float a = c.z * c.z;
	o = vec4( s, dot( s, s ), a * a );
}`;

const ENCODE = (blocks: Blocks, holds: Holds, pairs: number) => `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uSource;
uniform sampler2D uMoments;
uniform int uLevel;
uniform ivec2 uSize;
uniform bool uFlip;
uniform float uCover[ 10 ];
layout( location = 0 ) out uvec4 o;

#define V vec3
V px[ 16 ];

V look( ivec2 p ) {
	p = min( p, uSize - 1 );
	if ( uFlip ) p.y = uSize.y - 1 - p.y;
	vec4 c = texelFetch( uSource, p, uLevel );
	${holds === 'colour' ? 'c.rgb = mix( c.rgb * 12.92, 1.055 * pow( max( c.rgb, 0.0031308 ), vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, c.rgb ) );' : ''}
	${holds === 'relief' ? `if ( uLevel > 0 ) {
		vec4 m = texelFetch( uMoments, p, uLevel );
		// Bumps lost to the average scatter light as a rougher surface would: twice the variance of their slope
		float lost = max( m.z - dot( m.xy, m.xy ), 0.0 );
		c = vec4( m.xy * 0.5 + 0.5, sqrt( sqrt( min( m.w + lost, 1.0 ) ) ), 1.0 );
	}` : ''}
	${holds === 'cover' ? 'c.g *= uCover[ ( p.x * 5 / uSize.x ) + 5 * ( p.y * 2 / uSize.y ) ];' : ''}
	return min( c, 1.0 ).rgb * 255.0;
}

uvec4 bits = uvec4( 0u );
int at = 0;
void put( uint v, int n ) {
	int w = at >> 5, s = at & 31;
	bits[ w ] |= v << s;
	if ( s + n > 32 ) bits[ w + 1 ] |= v >> ( 32 - s );
	at += n;
}

V from, to; // the line through the colours of a region

/** The line closest to the texels in \`who\`, from one end of them to the other. @returns the squared distance that remains */
float fit( uint who, bool ends ) {
	V mean = V( 0.0 );
	float n = 0.0;
	for ( int i = 0; i < 16; i ++ ) if ( ( who >> i & 1u ) == 1u ) { mean += px[ i ]; n += 1.0; }
	mean /= max( n, 1.0 );
	mat3 cov = mat3( 0.0 );
	for ( int i = 0; i < 16; i ++ ) if ( ( who >> i & 1u ) == 1u ) { V d = px[ i ] - mean; cov += outerProduct( d, d ); }
	float all = cov[ 0 ][ 0 ] + cov[ 1 ][ 1 ] + cov[ 2 ][ 2 ];
	V axis = cov[ 0 ];
	float best = cov[ 0 ][ 0 ];
	for ( int c = 1; c < 3; c ++ ) if ( cov[ c ][ c ] > best ) { best = cov[ c ][ c ]; axis = cov[ c ]; }
	for ( int k = 0; k < ( ends ? 6 : 2 ); k ++ ) axis = cov * ( axis / max( max( abs( axis.x ), abs( axis.y ) ), max( abs( axis.z ), 1e-3 ) ) );
	float len = dot( axis, axis );
	axis = len > 1e-6 ? axis * inversesqrt( len ) : V( 0.0 );
	if ( ends ) {
		float lo = 0.0, hi = 0.0;
		for ( int i = 0; i < 16; i ++ ) if ( ( who >> i & 1u ) == 1u ) { float t = dot( px[ i ] - mean, axis ); lo = min( lo, t ); hi = max( hi, t ); }
		from = clamp( mean + axis * lo, 0.0, 255.0 );
		to = clamp( mean + axis * hi, 0.0, 255.0 );
	}
	return all - dot( axis, cov * axis );
}

int index[ 16 ];

/** Nearest of \`steps\` + 1 stops between two colours, for each texel in \`who\`. @returns the squared error */
float stops( uint who, V a, V b, int steps ) {
	V d = b - a;
	float inv = 1.0 / max( dot( d, d ), 1e-4 ), error = 0.0;
	for ( int i = 0; i < 16; i ++ ) if ( ( who >> i & 1u ) == 1u ) {
		int k = int( clamp( dot( px[ i ] - a, d ) * inv, 0.0, 1.0 ) * float( steps ) + 0.5 );
		index[ i ] = k;
		V e = px[ i ] - floor( mix( a, b, floor( float( k ) * 64.0 / float( steps ) + 0.5 ) / 64.0 ) + 0.5 );
		error += dot( e, e );
	}
	return error;
}

/** With the stops chosen, the two ends that suit them best (least squares) */
void refit( uint who, int steps ) {
	float aa = 0.0, ab = 0.0, bb = 0.0;
	V a = V( 0.0 ), b = V( 0.0 );
	for ( int i = 0; i < 16; i ++ ) if ( ( who >> i & 1u ) == 1u ) {
		float t = float( index[ i ] ) / float( steps ), s = 1.0 - t;
		aa += s * s; ab += s * t; bb += t * t;
		a += s * px[ i ]; b += t * px[ i ];
	}
	float det = aa * bb - ab * ab;
	if ( det < 1e-3 ) return;
	from = clamp( ( a * bb - b * ab ) / det, 0.0, 255.0 );
	to = clamp( ( b * aa - a * ab ) / det, 0.0, 255.0 );
}

${blocks === 'bc7' ? `
/** Seven bits a channel and an eighth they share. For the ends of a block with one region */
V seven( V v, out float low ) {
	V even = clamp( floor( v * 0.5 + 0.5 ), 0.0, 127.0 ) * 2.0;
	V odd = clamp( floor( ( v - 1.0 ) * 0.5 + 0.5 ), 0.0, 127.0 ) * 2.0 + 1.0;
	V e = even - v, f = odd - v;
	low = dot( f, f ) < dot( e, e ) ? 1.0 : 0.0;
	return low > 0.5 ? odd : even;
}
/** Six bits a channel and a seventh shared by both ends of a region, as the card widens them to eight */
V six( V v, float low ) {
	V q = clamp( floor( ( v * 127.0 / 255.0 - low ) * 0.5 + 0.5 ), 0.0, 63.0 ) * 2.0 + low;
	return q * 2.0 + floor( q / 64.0 );
}
const uint PAIRS[ 64 ] = uint[ 64 ]( ${PAIRS.map((p) => `${p}u`).join(', ')} );
const int ANCHORS[ 64 ] = int[ 64 ]( ${ANCHORS.join(', ')} );

void main() {
	ivec2 corner = ivec2( gl_FragCoord.xy ) * 4;
	for ( int i = 0; i < 16; i ++ ) px[ i ] = look( corner + ivec2( i & 3, i >> 2 ) );

	// One region with sixteen stops (mode 6)
	fit( 0xffffu, true );
	float least = 1e9;
	V a0 = from, b0 = to;
	float pa = 0.0, pb = 0.0;
	for ( int k = 0; k < 3; k ++ ) {
		float la, lb;
		V a = seven( from, la ), b = seven( to, lb );
		float e = stops( 0xffffu, a, b, 15 );
		if ( e < least ) { least = e; a0 = a; b0 = b; pa = la; pb = lb; }
		if ( k < 2 ) refit( 0xffffu, 15 );
	}

	${!pairs ? '' : `
	// Two regions with eight stops each (mode 1), where one line leaves too much
	int pair = - 1;
	V a1[ 2 ], b1[ 2 ];
	float p1[ 2 ];
	if ( least > 40.0 ) {
		float hope = 1e9;
		for ( int p = 0; p < ${pairs}; p ++ ) {
			float e = fit( PAIRS[ p ], false ) + fit( ~ PAIRS[ p ] & 0xffffu, false );
			if ( e < hope ) { hope = e; pair = p; }
		}
		float sum = 0.0;
		for ( int r = 0; r < 2; r ++ ) {
			uint who = r == 1 ? PAIRS[ pair ] : ~ PAIRS[ pair ] & 0xffffu;
			fit( who, true );
			float mine = 1e9;
			for ( int k = 0; k < 2; k ++ ) {
				V f = from, t = to;
				for ( int l = 0; l < 2; l ++ ) {
					V a = six( f, float( l ) ), b = six( t, float( l ) );
					float e = stops( who, a, b, 7 );
					if ( e < mine ) { mine = e; a1[ r ] = a; b1[ r ] = b; p1[ r ] = float( l ); }
				}
				if ( k == 0 ) { stops( who, f, t, 7 ); refit( who, 7 ); }
			}
			sum += mine;
		}
		if ( sum < least ) least = sum; else pair = - 1;
	}`}

	// One channel on its own beside a line through the other two, four stops each (mode 5)
	int apart = - 1;
	V a2, b2;
	if ( least > 40.0 ) for ( int c = 0; c < 3; c ++ ) {
		V keep = V( 1.0 );
		keep[ c ] = 0.0;
		V whole[ 16 ] = px;
		for ( int i = 0; i < 16; i ++ ) px[ i ] = whole[ i ] * keep;
		fit( 0xffffu, true );
		V a, b;
		float mine = 1e9;
		for ( int k = 0; k < 2; k ++ ) {
			V f = floor( from * 127.0 / 255.0 + 0.5 ), t = floor( to * 127.0 / 255.0 + 0.5 );
			f = f * 2.0 + floor( f / 64.0 ); t = t * 2.0 + floor( t / 64.0 );
			float e = stops( 0xffffu, f, t, 3 );
			if ( e < mine ) { mine = e; a = f; b = t; }
			if ( k == 0 ) refit( 0xffffu, 3 );
		}
		for ( int i = 0; i < 16; i ++ ) px[ i ] = whole[ i ] * ( 1.0 - keep );
		fit( 0xffffu, true );
		stops( 0xffffu, from, to, 3 );
		refit( 0xffffu, 3 );
		V f = floor( from + 0.5 ), t = floor( to + 0.5 );
		mine += stops( 0xffffu, f, t, 3 );
		px = whole;
		if ( mine < least ) { least = mine; apart = c; a2 = a; b2 = b; a2[ c ] = f[ c ]; b2[ c ] = t[ c ]; }
	}
	if ( apart >= 0 ) {
		V keep = V( 1.0 );
		keep[ apart ] = 0.0;
		V whole[ 16 ] = px;
		for ( int i = 0; i < 16; i ++ ) px[ i ] = whole[ i ] * keep;
		stops( 0xffffu, a2 * keep, b2 * keep, 3 );
		// The first texel's index is stored without its top bit, so it must not need it
		bool turn = index[ 0 ] > 1;
		int line[ 16 ] = index;
		for ( int i = 0; i < 16; i ++ ) px[ i ] = whole[ i ] * ( 1.0 - keep );
		stops( 0xffffu, a2 * ( 1.0 - keep ), b2 * ( 1.0 - keep ), 3 );
		bool turnAlone = index[ 0 ] > 1;
		put( 32u, 6 );
		put( uint( apart + 1 ), 2 );
		for ( int c = 0; c < 3; c ++ ) {
			// The channel on its own sits where alpha would; alpha, always full, in its place
			float f = c == apart ? 255.0 : a2[ c ], t = c == apart ? 255.0 : b2[ c ];
			put( uint( turn ? t : f ) >> 1, 7 );
			put( uint( turn ? f : t ) >> 1, 7 );
		}
		put( uint( turnAlone ? b2[ apart ] : a2[ apart ] ), 8 );
		put( uint( turnAlone ? a2[ apart ] : b2[ apart ] ), 8 );
		for ( int i = 0; i < 16; i ++ ) put( uint( turn ? 3 - line[ i ] : line[ i ] ), i == 0 ? 1 : 2 );
		for ( int i = 0; i < 16; i ++ ) put( uint( turnAlone ? 3 - index[ i ] : index[ i ] ), i == 0 ? 1 : 2 );
		o = bits;
		return;
	}

	${!pairs ? '' : `
	if ( pair >= 0 ) {
		uint second = PAIRS[ pair ];
		stops( second, a1[ 1 ], b1[ 1 ], 7 );
		stops( ~ second & 0xffffu, a1[ 0 ], b1[ 0 ], 7 );
		bvec2 turn = bvec2( index[ 0 ] > 3, index[ ANCHORS[ pair ] ] > 3 );
		put( 2u, 2 );
		put( uint( pair ), 6 );
		for ( int c = 0; c < 3; c ++ ) for ( int r = 0; r < 2; r ++ ) {
			put( uint( turn[ r ] ? b1[ r ][ c ] : a1[ r ][ c ] ) >> 2, 6 );
			put( uint( turn[ r ] ? a1[ r ][ c ] : b1[ r ][ c ] ) >> 2, 6 );
		}
		put( uint( p1[ 0 ] ), 1 );
		put( uint( p1[ 1 ] ), 1 );
		for ( int i = 0; i < 16; i ++ ) put( uint( turn[ int( second >> i & 1u ) ] ? 7 - index[ i ] : index[ i ] ), i == 0 || i == ANCHORS[ pair ] ? 2 : 3 );
		o = bits;
		return;
	}`}

	stops( 0xffffu, a0, b0, 15 );
	bool turn = index[ 0 ] > 7;
	if ( turn ) { V v = a0; a0 = b0; b0 = v; float p = pa; pa = pb; pb = p; }
	put( 64u, 7 );
	for ( int c = 0; c < 4; c ++ ) {
		put( c < 3 ? uint( a0[ min( c, 2 ) ] ) >> 1 : 127u, 7 );
		put( c < 3 ? uint( b0[ min( c, 2 ) ] ) >> 1 : 127u, 7 );
	}
	put( uint( pa ), 1 );
	put( uint( pb ), 1 );
	for ( int i = 0; i < 16; i ++ ) put( uint( turn ? 15 - index[ i ] : index[ i ] ), i == 0 ? 3 : 4 );
	o = bits;
}` : `
void main() {
	ivec2 corner = ivec2( gl_FragCoord.xy ) * 4;
	for ( int i = 0; i < 16; i ++ ) px[ i ] = look( corner + ivec2( i & 3, i >> 2 ) );
	fit( 0xffffu, true );
	float least = 1e9;
	V a = from, b = to;
	for ( int k = 0; k < 3; k ++ ) {
		V f = floor( from + 0.5 ), t = floor( to + 0.5 );
		float e = stops( 0xffffu, f, t, 7 );
		if ( e < least ) { least = e; a = f; b = t; }
		if ( k < 2 ) refit( 0xffffu, 7 );
	}
	// The brighter end comes second: the other way round means another way of storing colours
	if ( dot( a, V( 1.0 ) ) > dot( b, V( 1.0 ) ) ) { V v = a; a = b; b = v; }
	stops( 0xffffu, a, b, 7 );
	// Four by four weights of eight stops, one region, both ends given in red, green and blue of eight bits
	put( 0x53u, 11 );
	put( 0u, 2 );
	put( 8u, 4 );
	for ( int c = 0; c < 3; c ++ ) { put( uint( a[ c ] ), 8 ); put( uint( b[ c ] ), 8 ); }
	// The stops are written from the far end of the block, back to front
	for ( int i = 0; i < 16; i ++ ) for ( int j = 0; j < 3; j ++ ) {
		int p = 127 - i * 3 - j;
		bits[ p >> 5 ] |= uint( index[ i ] >> j & 1 ) << ( p & 31 );
	}
	o = bits;
}`}
`;

/** Blocks drawn in one go. A large picture is packed in strips, so that no single one keeps the card busy for long */
const STRIP = 16384;

const GONE = 'Packing textures: the graphics card went away';
/** Alpha is not kept: one line through four channels leaves steps in soft edges */
const SEE_THROUGH = 'Packing textures: see-through';

export class BlockEncoder {
  private readonly programs = new Map<string, { program: WebGLProgram; at: Record<string, WebGLUniformLocation | null> }>();
  private readonly sheet: WebGLTexture;
  private readonly frame: WebGLFramebuffer;
  /** Slopes can only be averaged on a card that draws fractions */
  private readonly fractions: boolean;
  /** Asks whether a program is built without waiting for it */
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null;
  private sheetSize = [0, 0];

  constructor(private readonly gl: WebGL2RenderingContext, private readonly rest: () => Promise<void> = () => new Promise((r) => setTimeout(r))) {
    this.fractions = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    this.parallel = gl.getExtension('KHR_parallel_shader_compile');
    this.sheet = gl.createTexture();
    this.frame = gl.createFramebuffer();
    gl.bindVertexArray(gl.createVertexArray());
    gl.disable(gl.DITHER);
  }

  private async use(key: string, source: () => string) {
    const { gl } = this;
    let p = this.programs.get(key);
    if (!p) {
      const program = gl.createProgram();
      for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, source()]] as const) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, text);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      // These are long programs. Waiting for one holds up the card for the game as well, as both share its thread
      if (this.parallel) while (!gl.isContextLost() && !gl.getProgramParameter(program, this.parallel.COMPLETION_STATUS_KHR)) await this.rest();
      if (gl.isContextLost()) throw new Error(GONE);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Packing textures: ${gl.getAttachedShaders(program)!.map((s) => gl.getShaderInfoLog(s)).join('\n')}`);
      const at: Record<string, WebGLUniformLocation | null> = {};
      for (const name of ['uSource', 'uMoments', 'uLevel', 'uSize', 'uFlip', 'uCover']) at[name] = gl.getUniformLocation(program, name);
      this.programs.set(key, (p = { program, at }));
    }
    gl.useProgram(p.program);
    return p.at;
  }

  private texture(unit: number, format: number, width: number, height: number, levels: number) {
    const { gl } = this;
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return t;
  }

  /** What each of the ten sorts of foliage must be multiplied with, copy by copy, to cover as much as it does close by */
  private covers(source: WebGLTexture, width: number, height: number, levels: number, limit: number, boost: number) {
    const { gl } = this;
    const gains: Float32Array[] = [];
    const shown = new Float64Array(10);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    for (let l = 0; l < levels; l++) {
      const w = Math.max(1, width >> l), h = Math.max(1, height >> l);
      const gain = new Float32Array(10).fill(1);
      gains.push(gain);
      // Down there a sort of leaf is only a few dots wide
      if (w < 40 || h < 16) { gain.set(gains[l - 1] ?? gain); continue; }
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, source, l);
      const all = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, all);
      const count = new Uint32Array(10 * 256);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) count[(Math.floor((x * 5) / w) + 5 * Math.floor((y * 2) / h)) * 256 + all[(y * w + x) * 4 + 1]]++;
      for (let k = 0; k < 10; k++) {
        let total = 0, above = 0;
        for (let v = 0; v < 256; v++) total += count[k * 256 + v];
        if (l === 0) {
          for (let v = Math.ceil(limit * 255); v < 256; v++) above += count[k * 256 + v];
          shown[k] = above / total;
          continue;
        }
        let v = 255;
        for (; v > 1; v--) if ((above += count[k * 256 + v]) >= shown[k] * total) break;
        // The material already lifts the smaller copies by a rule of thumb: leave that part to it
        gain[k] = Math.min(4, Math.max(0.5, (limit * 255) / v / (1 + boost * l)));
      }
    }
    return gains;
  }

  /** @param limit cover below which a leaf is not drawn, and how much the material lifts it per smaller copy */
  async pack(image: TexImageSource | { data: Uint8Array; width: number; height: number }, { blocks, holds, pairs = 16, flip = false }: Packing, limit: [number, number] = [0.42, 0.16]): Promise<Packed> {
    const { gl } = this;
    const { width, height } = image as { width: number; height: number };
    const levels = levelsOf(width, height);
    const source = this.texture(0, holds === 'colour' ? gl.SRGB8_ALPHA8 : gl.RGBA8, width, height, levels);
    let moments: WebGLTexture | null = null;
    let pack: WebGLBuffer | null = null;
    try {
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      if ('data' in image) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, image.data);
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, image as TexImageSource);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (holds === 'relief' && this.fractions) {
        moments = this.texture(1, gl.RGBA16F, width, height, levels);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, moments, 0);
        const at = await this.use('moments', () => MOMENTS);
        gl.uniform1i(at.uSource, 0);
        gl.viewport(0, 0, width, height);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindTexture(gl.TEXTURE_2D, moments);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      const gains = holds === 'cover' ? this.covers(source, width, height, levels, ...limit) : undefined;
      const mean = this.average(source, width, height, levels, holds);
      if (mean[3] < 0.999) throw new Error(SEE_THROUGH);

      const [across, down] = [Math.ceil(width / 4), Math.ceil(height / 4)];
      if (this.sheetSize[0] < across || this.sheetSize[1] < down) {
        this.sheetSize = [Math.max(across, this.sheetSize[0]), Math.max(down, this.sheetSize[1])];
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.sheet);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, this.sheetSize[0], this.sheetSize[1], 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      }
      const kind: Holds = holds === 'relief' && !moments ? 'data' : holds;
      const at = await this.use(`${blocks} ${kind} ${pairs}`, () => ENCODE(blocks, kind, pairs));
      gl.uniform1i(at.uSource, 0);
      gl.uniform1i(at.uMoments, 1);
      gl.uniform1i(at.uFlip, flip ? 1 : 0);
      pack = gl.createBuffer();
      const out: Level[] = [];
      let bytes = 0;
      for (let l = 0; l < levels; l++) {
        const w = Math.max(1, width >> l), h = Math.max(1, height >> l);
        out.push({ width: w, height: h, data: new Uint8Array(Math.ceil(w / 4) * Math.ceil(h / 4) * 16) });
        bytes += out[l].data.length;
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sheet, 0);
      let offset = 0;
      for (let l = 0; l < levels; l++) {
        const { width: w, height: h, data } = out[l];
        const [bw, bh] = [Math.ceil(w / 4), Math.ceil(h / 4)];
        gl.uniform1i(at.uLevel, l);
        gl.uniform2i(at.uSize, w, h);
        if (gains) gl.uniform1fv(at.uCover, gains[l]);
        gl.viewport(0, 0, bw, bh);
        gl.enable(gl.SCISSOR_TEST);
        const rows = Math.max(1, Math.floor(STRIP / bw));
        for (let y = 0; y < bh; y += rows) {
          gl.scissor(0, y, bw, rows);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.readPixels(0, y, bw, Math.min(rows, bh - y), gl.RGBA_INTEGER, gl.UNSIGNED_INT, offset + y * bw * 16);
          // The small copies go together
          if (bw * bh >= STRIP) await this.done();
        }
        gl.disable(gl.SCISSOR_TEST);
        offset += data.length;
      }
      await this.done();
      offset = 0;
      for (const { data } of out) {
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, offset, data);
        offset += data.length;
      }
      if (gl.isContextLost()) throw new Error(GONE);
      return { levels: out, mean };
    } finally {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(pack);
      gl.deleteTexture(source);
      gl.deleteTexture(moments);
    }
  }

  /** What the smallest copy shows */
  private average(source: WebGLTexture, width: number, height: number, levels: number, holds: Holds): [number, number, number, number] {
    const { gl } = this;
    // Eight bits are too few for the light of a dark photo: gather the last few dozen texels instead
    const l = Math.max(0, levels - 6);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, source, l);
    const w = Math.max(1, width >> l), h = Math.max(1, height >> l);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const sum: [number, number, number, number] = [0, 0, 0, 0];
    for (let i = 0; i < px.length; i++) {
      const v = px[i] / 255;
      sum[i & 3] += holds === 'colour' && (i & 3) < 3 ? (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) : v;
    }
    return sum.map((v) => v / (w * h)) as [number, number, number, number];
  }

  /** Wait for the card without holding it up */
  private async done() {
    const { gl } = this;
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!fence) return;
    for (;;) {
      await this.rest();
      const state = gl.clientWaitSync(fence, 0, 0);
      if (state !== gl.TIMEOUT_EXPIRED) break;
    }
    gl.deleteSync(fence);
  }
}
