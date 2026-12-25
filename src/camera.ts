// Camera aan, juiste lens, en weer opstarten als iOS hem heeft stilgezet.

export interface Lens { id: string; label: string }
export type Size = '4k' | '4:3' | 'hd'
const SIZES: Record<Size, [number, number]> = { '4k': [3840, 2160], '4:3': [1920, 1440], hd: [1920, 1080] }

/** Namen van lenzen die op iPhones een ander beeld geven dan de gewone hoofdlens (Engels en Nederlands). */
const OTHER_LENS = /ultra|dual|dubbel|triple|drie|tele|front|voor/i

export class Camera {
  stream: MediaStream | null = null
  lens: Lens | null = null
  size: Size = '4k'
  onLost: (why: string) => void = () => {}

  constructor(readonly video: HTMLVideoElement) {
    video.playsInline = true
    video.muted = true
  }

  get track() { return this.stream?.getVideoTracks()[0] ?? null }
  get settings() { return this.track?.getSettings() ?? null }
  get capabilities() { return this.track?.getCapabilities?.() ?? null }
  /** Waar als er echt beeld binnenkomt. */
  get live() { return !!this.track && this.track.readyState === 'live' && !this.track.muted && this.video.videoWidth > 0 && !this.video.paused }

  async lenses(): Promise<Lens[]> {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.deviceId).map((d) => ({ id: d.deviceId, label: d.label || 'Camera' }))
  }

  async open(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Deze browser geeft geen toegang tot de camera.')
    await this.request()
    // Pas na toestemming zijn de namen van de lenzen bekend. Kies de gewone achterlens, zodat iOS niet zelf wisselt.
    if (!this.lens) {
      const back = (await this.lenses()).filter((l) => /back|rear|achter|environment/i.test(l.label)), main = back.find((l) => !OTHER_LENS.test(l.label))
      if (main && main.id !== this.settings?.deviceId) {
        this.lens = main
        await this.request()
      } else if (main) this.lens = main
    }
  }

  private async request(): Promise<void> {
    this.close()
    const [width, height] = SIZES[this.size]
    const ask = () => navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { ...(this.lens ? { deviceId: { exact: this.lens.id } } : { facingMode: { ideal: 'environment' } }), width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30, max: 30 } },
    })
    try {
      this.stream = await ask()
    } catch (e) {
      // Een lens kan na een herstart een ander nummer hebben.
      if (!this.lens || (e instanceof DOMException && e.name === 'NotAllowedError')) throw e
      this.lens = null
      this.stream = await ask()
    }
    const track = this.track!
    track.onended = () => this.onLost('iOS heeft de camera gestopt')
    this.video.srcObject = this.stream
    await this.video.play()
    if (!this.video.videoWidth) await new Promise<void>((ok, no) => {
      this.video.onresize = () => ok()
      setTimeout(() => no(new Error('De camera geeft geen beeld.')), 8000)
    })
  }

  close() {
    if (this.track) this.track.onended = null
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    this.video.srcObject = null
  }

  /** Kan de lamp van de telefoon aan? */
  get hasTorch() { return !!(this.capabilities as { torch?: boolean } | null)?.torch }
  async torch(on: boolean) {
    await this.track?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
  }

  async zoom(value: number) {
    await this.track?.applyConstraints({ advanced: [{ zoom: value } as MediaTrackConstraintSet] })
  }
}

/** Houdt het scherm aan. iOS laat de vergrendeling los zodra de app naar de achtergrond gaat, dus vraag hem steeds opnieuw. */
export class WakeLock {
  private lock: WakeLockSentinel | null = null
  problem = ''
  get on() { return !!this.lock && !this.lock.released }
  async hold() {
    if (this.on) return
    try {
      if (!('wakeLock' in navigator)) throw new Error('niet ondersteund')
      this.lock = await navigator.wakeLock.request('screen')
      this.problem = ''
    } catch (e) {
      this.problem = e instanceof Error ? e.message : String(e)
    }
  }
}
