import * as THREE from 'three'
import { createRandom, type Random } from './random'

// The "protagonists": the stars people create. They are the only elements bright
// enough to trigger bloom, they breathe, and they live closer than the background.

export type StarMedia = { kind: 'image' | 'video'; url: string }

export type UserStar = {
  index: number
  title: string
  /** Paragraphs separated by blank lines. Real stars allow up to 2000 characters. */
  message: string
  date: string
  media?: StarMedia
  position: THREE.Vector3
}

/** Region of the sky where user stars live. The camera limits match it, so every star stays reachable. */
export const STAGE = { yawLimit: 1.75, pitchMin: -0.3, pitchMax: 0.8 } as const

const MIN_RADIUS = 45
const MAX_RADIUS = 110
const BASE_SIZE_PX = 18
export const WARM_COLOR = new THREE.Color('#ffd6a0')
const STATE_IDLE = 0
const STATE_HOVERED = 1
const STATE_FOCUSED = 2

const TITLES = [
  'Nuestra primera cita',
  'El viaje a la playa',
  'Cuando nos conocimos',
  'La noche del concierto',
  'Tu cumpleaños',
  'Aquel atardecer',
  'El día que llegó Luna',
  'Mi graduación',
  'Lluvia en el parque',
  'Primer aniversario',
  'Café de los domingos',
  'El viaje por carretera',
  'La carta que nunca envié',
  'Bailando en la cocina',
  'La mudanza',
  'Nuestra canción',
  'Noche de películas',
  'El primer "te quiero"',
  'Vacaciones en la montaña',
  'La cena sorpresa',
]

// Sample data only: combined with TITLES so 150 stars never repeat a label.
const TITLE_QUALIFIERS = ['en la playa', 'bajo la lluvia', 'con la familia', 'de 2024', 'en Medellín', 'de madrugada', 'en diciembre']

const MESSAGES = [
  'Ese día el cielo estaba despejado y prometimos volver cada año. Todavía guardo la foto borrosa que tomaste.',
  'No hacía falta decir nada. Nos quedamos mirando el mar hasta que se hizo de noche.',
  [
    'Llegamos al mirador cuando ya casi no quedaba luz. Hacía frío, el carro se había varado dos veces en la subida y estábamos convencidos de que no íbamos a alcanzar a ver nada.',
    'Pero el cielo se abrió de golpe. Las nubes bajaron hacia el valle y arriba quedó todo despejado, con más estrellas de las que habíamos visto en la vida. Nos quedamos callados un buen rato, compartiendo la misma chaqueta.',
    'Me dijiste que algún día ibas a ponerle nombre a una estrella para mí. Esta es la mía para ti.',
  ].join('\n\n'),
  'Llegaste tarde, con el pelo mojado y una sonrisa enorme. Ahí supe que algo iba a cambiar.',
  'Cantamos tan fuerte que al día siguiente no teníamos voz. Valió cada segundo.',
  [
    'No sé muy bien por dónde empezar, así que empiezo por el principio.',
    'El día que nos conocimos llovía tanto que la mitad de la gente canceló. Yo casi también. Me quedé porque ya había pagado el parqueadero y me daba pereza perder la plata, y esa es la razón más tonta y más importante de mi vida.',
    'Te sentaste al lado mío porque era la única silla seca. Hablamos de música, de lo mala que estaba la película y de por qué nadie en Medellín sabe manejar con lluvia. Cuando se acabó la función seguimos hablando en la entrada, debajo de un alero diminuto, hasta que el señor de la taquilla nos pidió que nos fuéramos porque iba a cerrar.',
    'Desde ese día han pasado muchas cosas. Mudanzas, trabajos nuevos, un perro que se come los cojines, dos viajes que salieron mal y uno que salió perfecto. Hubo semanas difíciles en las que casi no nos veíamos y noches enteras hablando de todo y de nada. Aprendí que me gusta cómo piensas en voz alta, que te ríes antes de terminar tus propios chistes y que siempre sabes cuándo necesito silencio.',
    'También aprendí que las cosas importantes casi nunca se sienten importantes cuando pasan. Se sienten como un martes cualquiera, como una lluvia que no para, como una silla seca en un teatro medio vacío.',
    'Por eso quería guardar este recuerdo aquí, en un lugar que no se moja ni se pierde en el teléfono. Cada vez que mires esta estrella quiero que te acuerdes de que todo empezó con una casualidad y siguió porque los dos decidimos quedarnos.',
    'Gracias por quedarte. Con todo mi amor, hoy y en cada aniversario que nos falte por celebrar.',
  ].join('\n\n'),
  'Un pequeño recuerdo para que esta estrella brille cada vez que vuelvas a mirar el cielo.',
]

// Sample media only: public placeholder photos and a short CC0 clip (real videos are 1-6 s).
const SAMPLE_VIDEO_URL = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'
const MEDIA_PATTERN: Array<StarMedia['kind'] | null> = ['image', null, 'video', 'image', null]

const DATE_FORMAT = new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric' })
const FIRST_DATE = Date.UTC(2023, 0, 1)
const LAST_DATE = Date.UTC(2026, 10, 30)

const VERTEX_SHADER = /* glsl */ `
  attribute float aScale;
  attribute float aPhase;
  attribute float aState;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uBaseSize;
  uniform float uIntensity;
  uniform float uHasFocus;
  uniform float uFocusFade;
  varying float vBreath;
  varying float vState;
  varying float vEnergy;

  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;

    float breath = 0.5 + 0.5 * sin(uTime * 1.1 + aPhase);
    float isHovered = step(0.5, aState) * (1.0 - step(1.5, aState));
    float isFocused = step(1.5, aState);
    // Closer stars read slightly larger: a depth cue without letting far ones vanish.
    float depthScale = clamp(70.0 / max(-mvPosition.z, 0.001), 0.75, 1.6);
    float stateScale = 1.0 + 0.35 * isHovered + 0.6 * isFocused;
    gl_PointSize = uBaseSize * aScale * (0.9 + 0.15 * breath) * stateScale * depthScale * uPixelRatio;

    // While one star is focused, the rest step back so it owns the scene.
    float dimmed = mix(1.0, 0.55, uHasFocus * (1.0 - isFocused));
    vBreath = breath;
    vState = aState;
    // The close-up corona replaces the focused point as the camera arrives.
    vEnergy = uIntensity * dimmed * (1.0 - uFocusFade * isFocused);
  }
`

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  varying float vBreath;
  varying float vState;
  varying float vEnergy;

  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float core = exp(-d * d * 28.0);
    float halo = exp(-d * d * 4.5) * 0.45;
    // Only hover gets a ring; a focused star is shown by the close-up instead.
    float isHovered = step(0.5, vState) * (1.0 - step(1.5, vState));
    float ring = (1.0 - smoothstep(0.0, 0.06, abs(d - 0.72))) * isHovered;

    vec3 coreColor = mix(uColor, vec3(1.0), 0.65);
    vec3 color = uColor * halo * (0.7 + 0.3 * vBreath) + coreColor * core * (2.4 + 0.8 * vBreath);
    color = color * vEnergy + uColor * ring * 0.9;

    float mask = 1.0 - smoothstep(0.8, 1.0, d);
    gl_FragColor = vec4(color, mask);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

export class UserStarField {
  readonly points: THREE.Points
  stars: UserStar[] = []
  private readonly material: THREE.ShaderMaterial
  private hoveredIndex = -1
  private focusedIndex = -1

  constructor(count: number, pixelRatio: number) {
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: pixelRatio },
        uBaseSize: { value: BASE_SIZE_PX },
        uIntensity: { value: 1 },
        uHasFocus: { value: 0 },
        uFocusFade: { value: 0 },
        uColor: { value: WARM_COLOR.clone() },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    this.points = new THREE.Points(new THREE.BufferGeometry(), this.material)
    this.points.renderOrder = 2
    this.points.frustumCulled = false
    this.setCount(count)
  }

  setCount(count: number): void {
    this.stars = generateStars(count)
    const random = createRandom(97 + count)
    const positions = new Float32Array(count * 3)
    const scales = new Float32Array(count)
    const phases = new Float32Array(count)
    const states = new Float32Array(count)

    this.stars.forEach((star, i) => {
      positions[i * 3] = star.position.x
      positions[i * 3 + 1] = star.position.y
      positions[i * 3 + 2] = star.position.z
      scales[i] = 0.85 + random() * 0.4
      phases[i] = random() * Math.PI * 2
    })

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geometry.setAttribute('aScale', new THREE.BufferAttribute(scales, 1))
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1))
    geometry.setAttribute('aState', new THREE.BufferAttribute(states, 1))

    this.points.geometry.dispose()
    this.points.geometry = geometry
    this.hoveredIndex = -1
    this.focusedIndex = -1
    this.material.uniforms.uHasFocus.value = 0
  }

  setHovered(index: number): void {
    if (index === this.hoveredIndex) return
    this.hoveredIndex = index
    this.refreshStates()
  }

  setFocused(index: number): void {
    if (index === this.focusedIndex) return
    this.focusedIndex = index
    this.material.uniforms.uHasFocus.value = index >= 0 ? 1 : 0
    this.refreshStates()
  }

  setIntensity(value: number): void {
    this.material.uniforms.uIntensity.value = value
  }

  setFocusFade(value: number): void {
    this.material.uniforms.uFocusFade.value = value
  }

  update(elapsed: number): void {
    this.material.uniforms.uTime.value = elapsed
  }

  private refreshStates(): void {
    const attribute = this.points.geometry.getAttribute('aState')
    if (!(attribute instanceof THREE.BufferAttribute)) return
    for (let i = 0; i < attribute.count; i++) {
      const state = i === this.focusedIndex ? STATE_FOCUSED : i === this.hoveredIndex ? STATE_HOVERED : STATE_IDLE
      attribute.setX(i, state)
    }
    attribute.needsUpdate = true
  }
}

function generateStars(count: number): UserStar[] {
  const random = createRandom(1337 + count)
  // The stage grows with the cast: a handful of stars stays close to the initial view.
  const spread = 0.45 + 0.55 * Math.min(count / 100, 1)
  const yawSpan = STAGE.yawLimit * 0.92 * spread
  const sinMin = Math.sin(STAGE.pitchMin * 0.9)
  const sinMax = Math.sin(STAGE.pitchMax * 0.9)
  const stageArea = 2 * yawSpan * (sinMax - sinMin)
  const minAngle = Math.sqrt(stageArea / Math.max(count, 1)) * 0.55

  const directions: THREE.Vector3[] = []
  const stars: UserStar[] = []

  for (let index = 0; index < count; index++) {
    let direction = sampleStageDirection(random, yawSpan, sinMin, sinMax)
    for (let attempt = 0; attempt < 40 && !isFarEnough(direction, directions, minAngle); attempt++) {
      direction = sampleStageDirection(random, yawSpan, sinMin, sinMax)
    }
    directions.push(direction)

    const radius = MIN_RADIUS + random() * (MAX_RADIUS - MIN_RADIUS)
    stars.push({
      index,
      title: titleFor(index),
      message: MESSAGES[index % MESSAGES.length],
      date: DATE_FORMAT.format(new Date(FIRST_DATE + random() * (LAST_DATE - FIRST_DATE))),
      media: mediaFor(index),
      position: direction.clone().multiplyScalar(radius),
    })
  }

  return stars
}

function sampleStageDirection(random: Random, yawSpan: number, sinMin: number, sinMax: number): THREE.Vector3 {
  const yaw = (random() * 2 - 1) * yawSpan
  // Sampling sin(pitch) uniformly keeps the density even across the sphere.
  const pitch = Math.asin(sinMin + random() * (sinMax - sinMin))
  return new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))
}

function isFarEnough(direction: THREE.Vector3, others: THREE.Vector3[], minAngle: number): boolean {
  return others.every((other) => other.angleTo(direction) >= minAngle)
}

function mediaFor(index: number): StarMedia | undefined {
  const kind = MEDIA_PATTERN[index % MEDIA_PATTERN.length]
  if (kind === 'image') return { kind, url: `https://picsum.photos/seed/cielo-${index}/900/700` }
  if (kind === 'video') return { kind, url: SAMPLE_VIDEO_URL }
  return undefined
}

function titleFor(index: number): string {
  const title = TITLES[index % TITLES.length]
  const round = Math.floor(index / TITLES.length)
  return round === 0 ? title : `${title} ${TITLE_QUALIFIERS[(round - 1) % TITLE_QUALIFIERS.length]}`
}
