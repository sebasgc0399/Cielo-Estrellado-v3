import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { Background } from './background'
import { CameraRig } from './cameraRig'
import { StarCloseUp } from './closeUp'
import { requireElement } from './dom'
import { Overlay, projectStars, type ScreenStar } from './overlay'
import { Ui } from './ui'
import { STAGE, UserStarField, WARM_COLOR } from './userStars'

const INITIAL_STAR_COUNT = 50
/** How much the background steps back while a star is in close-up. */
const FOCUS_BACKGROUND_DIM = 0.45
/** Keeps a focused star from being pushed against the top edge by a tall memory panel. */
const MAX_FRAMING_Y = 0.75
const BLOOM_STRENGTH = 0.9
const BLOOM_RADIUS = 0.55
// Only values above this luminance glow; the background is tuned to stay below it.
const BLOOM_THRESHOLD = 0.85
const CAMERA_LIMIT_MARGIN = 0.12
const FPS_WINDOW_MS = 500

const isSmallScreen = Math.min(window.innerWidth, window.innerHeight) < 700
const pixelRatio = Math.min(window.devicePixelRatio || 1, isSmallScreen ? 1.75 : 2)
const pickRadiusPx = isSmallScreen ? 34 : 26

const canvas = requireElement('#sky', HTMLCanvasElement)
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })
renderer.setPixelRatio(pixelRatio)
renderer.setClearColor(0x02030a)
renderer.toneMapping = THREE.ACESFilmicToneMapping

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 3000)

const background = new Background({
  renderer,
  starCount: isSmallScreen ? 14000 : 28000,
  dustCount: isSmallScreen ? 500 : 900,
  pixelRatio,
})
scene.add(background.group)

const field = new UserStarField(INITIAL_STAR_COUNT, pixelRatio)
scene.add(field.points)

const closeUp = new StarCloseUp(WARM_COLOR)
scene.add(closeUp.mesh)

const composer = new EffectComposer(renderer)
composer.setPixelRatio(pixelRatio)
composer.addPass(new RenderPass(scene, camera))
const bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD)
composer.addPass(bloomPass)
composer.addPass(new OutputPass())

const rig = new CameraRig(camera, canvas, {
  yawLimit: STAGE.yawLimit + CAMERA_LIMIT_MARGIN,
  pitchMin: STAGE.pitchMin - CAMERA_LIMIT_MARGIN,
  pitchMax: STAGE.pitchMax + CAMERA_LIMIT_MARGIN,
})
const overlay = new Overlay(requireElement('#overlay', HTMLCanvasElement), requireElement('#labels', HTMLElement))
const screenStars: ScreenStar[] = []
let showIndicators = true
let hoveredIndex = -1
let focusedIndex = -1
let backgroundIntensity = 1

const ui = new Ui(
  {
    onCountChange: (count) => {
      returnToSky()
      field.setCount(count)
      hoveredIndex = -1
    },
    onBackgroundIntensityChange: (value) => {
      backgroundIntensity = value
    },
    onStarIntensityChange: (value) => field.setIntensity(value),
    onBloomToggle: (enabled) => {
      bloomPass.enabled = enabled
    },
    onIndicatorsToggle: (enabled) => {
      showIndicators = enabled
    },
    onReturn: () => returnToSky(),
  },
  INITIAL_STAR_COUNT,
)

function pickStar(x: number, y: number): number {
  let bestIndex = -1
  let bestDistance = pickRadiusPx
  for (const star of screenStars) {
    if (!star.visible) continue
    const distance = Math.hypot(star.x - x, star.y - y)
    if (distance < bestDistance) {
      bestIndex = star.index
      bestDistance = distance
    }
  }
  return bestIndex
}

function focusStar(index: number): void {
  const star = field.stars[index]
  if (!star) return
  focusedIndex = index
  hoveredIndex = -1
  field.setHovered(-1)
  field.setFocused(index)
  closeUp.setTarget(index)
  closeUp.setBacklight(false)
  canvas.classList.remove('is-pointing')
  ui.prepareMemory(star)
  applyFraming()
  // The flight belongs to the star; on arrival the memory takes over and the star only lights it.
  rig.focusOn(star.position, () => {
    if (focusedIndex !== index) return
    ui.revealMemory()
    closeUp.setBacklight(true)
  })
}

function returnToSky(): void {
  if (focusedIndex < 0) return
  focusedIndex = -1
  field.setFocused(-1)
  closeUp.setTarget(-1)
  closeUp.setBacklight(false)
  ui.hideCard()
  rig.returnHome()
}

/** Places the focused star right behind the memory panel's top edge, so it rises behind the content. */
function applyFraming(): void {
  const panel = ui.memoryRect()
  const x = ((panel.left + panel.width / 2) / window.innerWidth) * 2 - 1
  const y = 1 - (panel.top / window.innerHeight) * 2
  rig.setFraming(x, Math.min(y, MAX_FRAMING_Y))
}

rig.onTap = (x, y) => {
  const index = pickStar(x, y)
  if (index >= 0 && index !== focusedIndex) {
    focusStar(index)
    return
  }
  if (index < 0) returnToSky()
}

rig.onHover = (x, y) => {
  if (focusedIndex >= 0) return
  const index = pickStar(x, y)
  if (index === hoveredIndex) return
  hoveredIndex = index
  field.setHovered(index)
  canvas.classList.toggle('is-pointing', index >= 0)
}

rig.onInteraction = () => ui.hideHint()

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') returnToSky()
})

function resize(): void {
  const width = window.innerWidth
  const height = window.innerHeight
  renderer.setSize(width, height, false)
  composer.setSize(width, height)
  rig.setViewport(width, height)
  overlay.resize(width, height, pixelRatio)
  if (focusedIndex >= 0) applyFraming()
}

window.addEventListener('resize', resize)
resize()

const startTime = performance.now()
let lastTime = startTime
let fpsFrames = 0
let fpsWindowStart = startTime

renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min((now - lastTime) / 1000, 0.05)
  const elapsed = (now - startTime) / 1000
  lastTime = now

  rig.update(dt, elapsed)
  camera.updateMatrixWorld()
  closeUp.update(dt, elapsed, camera, field.stars)
  background.setIntensity(backgroundIntensity * (1 - FOCUS_BACKGROUND_DIM * closeUp.reveal))
  background.update(elapsed, camera.position)
  field.setFocusFade(closeUp.reveal)
  field.update(elapsed)

  projectStars(field.stars, camera, window.innerWidth, window.innerHeight, screenStars)
  overlay.render(screenStars, field.stars, {
    hoveredIndex,
    focusedIndex,
    showIndicators: showIndicators && focusedIndex < 0 && !rig.isFlying(),
  })
  composer.render()

  fpsFrames += 1
  if (now - fpsWindowStart >= FPS_WINDOW_MS) {
    ui.setFps(Math.round((fpsFrames * 1000) / (now - fpsWindowStart)))
    fpsFrames = 0
    fpsWindowStart = now
  }
})
