// Berichten tussen het scherm en de herkenning in de worker. Beeldbuffers gaan heen en weer in plaats van
// steeds nieuw geheugen te vragen.
import type { Board, Quality } from './vision/board.ts'
import type { Radii } from './vision/calibration.ts'
import type { Box } from './vision/cv.ts'
import type { Dart } from './vision/darts.ts'
import type { State } from './vision/engine.ts'
import type { M3, P2 } from './vision/math.ts'
import type { Status } from './vision/tracker.ts'

export interface CalInfo { toImage: M3; radii: Radii; size: P2; errorMm: number; box: Box; camera: P3 | null }
export type P3 = [number, number, number]
export interface Shot { buf: ArrayBuffer; w: number; h: number }

export type ToWorker =
  | { type: 'init'; base: string }
  | ({ type: 'look' } & Shot)
  | ({ type: 'calibrate'; turn: number; at: P2; size: P2 } & Shot)
  | { type: 'start' }
  | { type: 'wake' }
  | { type: 'missed' }
  | ({ type: 'frame'; now: number } & Shot)

export interface ThrowInfo { dart: Dart | null; missed: boolean; before: Blob; after: Blob }
export type FromWorker =
  | { type: 'ready'; ms: number }
  | { type: 'error'; message: string }
  | { type: 'looked'; buf: ArrayBuffer; board: Board | null; quality: Quality | null }
  | { type: 'calibrated'; buf: ArrayBuffer; cal: CalInfo | null; quality: Quality | null; ms: number }
  | { type: 'frame'; buf: ArrayBuffer; state: State; status: Status; shiftMm: number | null; gain: number; blur: number; ms: number; heap: number; cal: CalInfo | null; cleared: number | null }
  | { type: 'throw'; info: ThrowInfo; ms: number }
