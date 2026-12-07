import * as THREE from 'three'
import type { UserStar } from './userStars'

// Screen-space helpers that keep the protagonists findable: proximity labels
// and edge indicators for stars outside the current view.

export type ScreenStar = {
  index: number
  x: number
  y: number
  visible: boolean
  /** Screen-space direction (y down) toward the star, valid even when it is behind the camera. */
  directionX: number
  directionY: number
}

export type OverlayState = { hoveredIndex: number; focusedIndex: number; showIndicators: boolean }

type LabelBox = { left: number; top: number; width: number; height: number }

function overlaps(a: LabelBox, b: LabelBox): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height
}

// With few stars on screen every one is labeled; when crowded, only the ones
// near the center are, like a spotlight that follows the view.
const LABEL_POOL_SIZE = 8
const CROWDED_LABEL_COUNT = 4
const LABEL_OFFSET_PX = 20
const LABEL_RADIUS_RATIO = 0.3
// Must match .star-label in index.html: used to keep labels from overlapping each other.
const LABEL_FONT = '12px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
const LABEL_PADDING_PX = 22
const LABEL_HEIGHT_PX = 24
const LABEL_MAX_WIDTH_PX = 240
const INDICATOR_BUCKETS = 36
const EDGE_MARGIN_PX = 16

const projected = new THREE.Vector3()
const viewSpace = new THREE.Vector3()

export function projectStars(
  stars: UserStar[],
  camera: THREE.Camera,
  width: number,
  height: number,
  out: ScreenStar[],
): void {
  for (let i = 0; i < stars.length; i++) {
    const position = stars[i].position
    viewSpace.copy(position).applyMatrix4(camera.matrixWorldInverse)
    projected.copy(position).project(camera)
    const x = (projected.x * 0.5 + 0.5) * width
    const y = (-projected.y * 0.5 + 0.5) * height
    const inFront = viewSpace.z < 0

    const entry = out[i] ?? { index: i, x: 0, y: 0, visible: false, directionX: 0, directionY: 0 }
    entry.index = i
    entry.x = x
    entry.y = y
    entry.visible = inFront && x >= 0 && x <= width && y >= 0 && y <= height
    entry.directionX = viewSpace.x
    entry.directionY = -viewSpace.y
    out[i] = entry
  }
  out.length = stars.length
}

export class Overlay {
  private readonly context: CanvasRenderingContext2D
  private readonly labels: HTMLDivElement[] = []
  private readonly slotStar: number[] = new Array<number>(LABEL_POOL_SIZE).fill(-1)
  private readonly bucketCounts = new Float32Array(INDICATOR_BUCKETS)
  private readonly labelWidths = new Map<string, number>()
  private width = 0
  private height = 0

  constructor(
    private readonly canvas: HTMLCanvasElement,
    labelsRoot: HTMLElement,
  ) {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('2D canvas is not supported')
    this.context = context

    for (let i = 0; i < LABEL_POOL_SIZE; i++) {
      const label = document.createElement('div')
      label.className = 'star-label'
      labelsRoot.appendChild(label)
      this.labels.push(label)
    }
  }

  resize(width: number, height: number, pixelRatio: number): void {
    this.width = width
    this.height = height
    this.canvas.width = Math.round(width * pixelRatio)
    this.canvas.height = Math.round(height * pixelRatio)
    this.context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  }

  render(screenStars: ScreenStar[], stars: UserStar[], state: OverlayState): void {
    this.renderLabels(screenStars, stars, state)
    this.renderIndicators(screenStars, state)
  }

  private renderLabels(screenStars: ScreenStar[], stars: UserStar[], state: OverlayState): void {
    const chosen = state.focusedIndex >= 0 ? [] : this.chooseLabels(screenStars, stars, state.hoveredIndex)

    // Keep each star in the same label slot between frames so labels fade instead of swapping text.
    for (let slot = 0; slot < LABEL_POOL_SIZE; slot++) {
      if (!chosen.includes(this.slotStar[slot])) this.slotStar[slot] = -1
    }
    for (const index of chosen) {
      if (this.slotStar.includes(index)) continue
      const free = this.slotStar.indexOf(-1)
      if (free >= 0) this.slotStar[free] = index
    }

    this.labels.forEach((label, slot) => {
      const index = this.slotStar[slot]
      if (index < 0) {
        label.classList.remove('is-visible')
        return
      }
      const screenStar = screenStars[index]
      const title = stars[index].title
      if (label.textContent !== title) label.textContent = title
      label.style.transform = `translate(${screenStar.x}px, ${screenStar.y + LABEL_OFFSET_PX}px) translateX(-50%)`
      label.classList.add('is-visible')
    })
  }

  private chooseLabels(screenStars: ScreenStar[], stars: UserStar[], hoveredIndex: number): number[] {
    const visible = screenStars.filter((star) => star.visible)
    const crowded = visible.length > LABEL_POOL_SIZE
    const limit = crowded ? CROWDED_LABEL_COUNT : LABEL_POOL_SIZE
    const candidates = crowded ? this.nearCenter(visible) : visible.map((star) => star.index)

    // Priority: hovered star, then labels already on screen (so they do not flicker), then the rest.
    const hovered = hoveredIndex >= 0 && screenStars[hoveredIndex]?.visible ? [hoveredIndex] : []
    const others = candidates.filter((index) => index !== hoveredIndex)
    const shown = others.filter((index) => this.slotStar.includes(index))
    const ordered = [...hovered, ...shown, ...others.filter((index) => !shown.includes(index))]

    const chosen: number[] = []
    const boxes: LabelBox[] = []
    for (const index of ordered) {
      if (chosen.length >= limit) break
      const box = this.labelBox(screenStars[index], stars[index].title)
      if (boxes.some((other) => overlaps(box, other))) continue
      chosen.push(index)
      boxes.push(box)
    }
    return chosen
  }

  private nearCenter(visible: ScreenStar[]): number[] {
    const centerX = this.width / 2
    const centerY = this.height / 2
    const radius = Math.min(this.width, this.height) * LABEL_RADIUS_RATIO
    return visible
      .map((star) => ({ index: star.index, distance: Math.hypot(star.x - centerX, star.y - centerY) }))
      .filter((candidate) => candidate.distance < radius)
      .sort((a, b) => a.distance - b.distance)
      .map((candidate) => candidate.index)
  }

  private labelBox(star: ScreenStar, title: string): LabelBox {
    let width = this.labelWidths.get(title)
    if (width === undefined) {
      this.context.font = LABEL_FONT
      width = Math.min(this.context.measureText(title).width + title.length * 0.24 + LABEL_PADDING_PX, LABEL_MAX_WIDTH_PX)
      this.labelWidths.set(title, width)
    }
    return { left: star.x - width / 2, top: star.y + LABEL_OFFSET_PX, width, height: LABEL_HEIGHT_PX }
  }

  private renderIndicators(screenStars: ScreenStar[], state: OverlayState): void {
    const context = this.context
    context.clearRect(0, 0, this.width, this.height)
    if (!state.showIndicators) return

    // Group off-screen stars by direction so 150 stars become a few readable hints.
    this.bucketCounts.fill(0)
    let hasOffscreen = false
    for (const star of screenStars) {
      if (star.visible) continue
      const directionY = Math.abs(star.directionX) + Math.abs(star.directionY) < 1e-4 ? 1 : star.directionY
      const angle = Math.atan2(directionY, star.directionX)
      const bucket = ((Math.round((angle / (Math.PI * 2)) * INDICATOR_BUCKETS) % INDICATOR_BUCKETS) + INDICATOR_BUCKETS) % INDICATOR_BUCKETS
      this.bucketCounts[bucket] += 1
      hasOffscreen = true
    }
    if (!hasOffscreen) return

    const centerX = this.width / 2
    const centerY = this.height / 2
    const halfWidth = centerX - EDGE_MARGIN_PX
    const halfHeight = centerY - EDGE_MARGIN_PX

    for (let bucket = 0; bucket < INDICATOR_BUCKETS; bucket++) {
      const count = this.bucketCounts[bucket]
      if (count === 0) continue
      const angle = (bucket / INDICATOR_BUCKETS) * Math.PI * 2
      const cos = Math.cos(angle)
      const sin = Math.sin(angle)
      const reach = Math.min(halfWidth / Math.max(Math.abs(cos), 1e-4), halfHeight / Math.max(Math.abs(sin), 1e-4))
      const weight = Math.min(count, 12)
      const size = 5 + weight * 0.5

      // An arrow, not a dot: a dot at the edge reads as one more star.
      context.save()
      context.translate(centerX + cos * reach, centerY + sin * reach)
      context.rotate(angle)
      context.beginPath()
      context.moveTo(size, 0)
      context.lineTo(-size * 0.6, size * 0.75)
      context.lineTo(-size * 0.6, -size * 0.75)
      context.closePath()
      context.fillStyle = `rgba(255, 226, 186, ${0.35 + weight * 0.04})`
      context.fill()
      context.restore()
    }
  }
}
