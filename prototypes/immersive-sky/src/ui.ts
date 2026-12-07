import { requireElement } from './dom'
import type { StarMedia, UserStar } from './userStars'

export type UiCallbacks = {
  onCountChange: (count: number) => void
  onBackgroundIntensityChange: (value: number) => void
  onStarIntensityChange: (value: number) => void
  onBloomToggle: (enabled: boolean) => void
  onIndicatorsToggle: (enabled: boolean) => void
  onReturn: () => void
}

const COMPACT_LAYOUT_MAX_WIDTH = 640

export class Ui {
  private readonly card = requireElement('#card', HTMLElement)
  private readonly cardScroll = requireElement('#card-scroll', HTMLElement)
  private readonly cardMedia = requireElement('#card-media', HTMLElement)
  private readonly cardImage = requireElement('#card-image', HTMLImageElement)
  private readonly cardVideo = requireElement('#card-video', HTMLVideoElement)
  private readonly cardDate = requireElement('#card-date', HTMLElement)
  private readonly cardTitle = requireElement('#card-title', HTMLElement)
  private readonly cardMessage = requireElement('#card-message', HTMLElement)
  private readonly fps = requireElement('#fps', HTMLElement)
  private readonly hint = requireElement('#hint', HTMLElement)
  private readonly countButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-count]'))

  constructor(callbacks: UiCallbacks, initialCount: number) {
    requireElement('#panel', HTMLDetailsElement).open = window.innerWidth > COMPACT_LAYOUT_MAX_WIDTH

    for (const button of this.countButtons) {
      button.addEventListener('click', () => {
        const count = Number(button.dataset.count)
        this.setActiveCount(count)
        callbacks.onCountChange(count)
      })
    }
    this.setActiveCount(initialCount)

    // The HTML holds the defaults: each binding applies its initial value once.
    bindRange('#background-intensity', '#background-intensity-value', callbacks.onBackgroundIntensityChange)
    bindRange('#star-intensity', '#star-intensity-value', callbacks.onStarIntensityChange)
    bindToggle('#bloom-toggle', callbacks.onBloomToggle)
    bindToggle('#indicators-toggle', callbacks.onIndicatorsToggle)
    requireElement('#card-return', HTMLButtonElement).addEventListener('click', callbacks.onReturn)

    // A memory without its media still reads well: hide the frame instead of showing a broken one.
    this.cardImage.addEventListener('error', () => {
      this.cardMedia.hidden = true
    })
    this.cardVideo.addEventListener('error', () => {
      this.cardMedia.hidden = true
    })
  }

  /** Fills the memory panel while it is still hidden, so its size is known before the flight starts. */
  prepareMemory(star: UserStar): void {
    this.card.classList.remove('is-open')
    this.cardDate.textContent = star.date
    this.cardTitle.textContent = star.title
    this.cardMessage.replaceChildren(
      ...star.message.split(/\n{2,}/).map((text) => {
        const paragraph = document.createElement('p')
        paragraph.textContent = text
        return paragraph
      }),
    )
    this.setMedia(star.media)
    this.cardScroll.scrollTop = 0
    document.body.classList.add('is-focusing')
  }

  revealMemory(): void {
    this.card.classList.add('is-open')
    if (!this.cardVideo.hidden) this.cardVideo.play().catch(() => undefined)
  }

  hideCard(): void {
    this.card.classList.remove('is-open')
    document.body.classList.remove('is-focusing')
    this.cardVideo.pause()
  }

  /** The panel's final layout box: offsets ignore the entrance transform, unlike getBoundingClientRect. */
  memoryRect(): { left: number; top: number; width: number; height: number } {
    const card = this.card
    return { left: card.offsetLeft, top: card.offsetTop, width: card.offsetWidth, height: card.offsetHeight }
  }

  setFps(value: number): void {
    this.fps.textContent = `${value} fps`
  }

  hideHint(): void {
    this.hint.classList.add('is-hidden')
  }

  private setMedia(media: StarMedia | undefined): void {
    this.cardVideo.pause()
    this.cardMedia.hidden = media === undefined
    this.cardImage.hidden = media?.kind !== 'image'
    this.cardVideo.hidden = media?.kind !== 'video'
    if (media?.kind === 'image' && this.cardImage.getAttribute('src') !== media.url) this.cardImage.src = media.url
    if (media?.kind === 'video' && this.cardVideo.getAttribute('src') !== media.url) this.cardVideo.src = media.url
  }

  private setActiveCount(count: number): void {
    for (const button of this.countButtons) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.count) === count))
    }
  }
}

function bindRange(inputSelector: string, outputSelector: string, onChange: (value: number) => void): void {
  const input = requireElement(inputSelector, HTMLInputElement)
  const output = requireElement(outputSelector, HTMLOutputElement)
  const apply = (): void => {
    const value = Number(input.value)
    output.value = value.toFixed(2)
    onChange(value)
  }
  input.addEventListener('input', apply)
  apply()
}

function bindToggle(selector: string, onChange: (enabled: boolean) => void): void {
  const input = requireElement(selector, HTMLInputElement)
  const apply = (): void => onChange(input.checked)
  input.addEventListener('change', apply)
  apply()
}
