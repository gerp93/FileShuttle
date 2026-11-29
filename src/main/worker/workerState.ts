/** Who switched a worker's pause on: the person at the machine, or the hub (which may only set it, never lift a machine's own). */
export type PauseBy = 'machine' | 'hub';

/** A worker's pause switch as kept in `worker.json`. */
export interface PauseState {
  paused: boolean;
  /** Who set it; null when not paused. */
  by: PauseBy | null;
  /** When it was set (ISO); null when not paused. */
  since: string | null;
}

export const NOT_PAUSED: PauseState = { paused: false, by: null, since: null };

/**
 * Thrown for a run or an undo asked for while the worker is paused. While paused the worker runs nothing (scheduled,
 * watched or "Run now") and changes no files (an undo included): such a request is refused, not queued, so nothing
 * surprising happens when the pause is lifted.
 */
export class WorkerPausedError extends Error {
  constructor(public readonly pause: PauseState) {
    super(
      pause.by === 'hub'
        ? 'This machine is paused (the hub paused it), so it runs nothing until it is resumed.'
        : 'This machine is paused (it was paused on the machine itself), so it runs nothing until it is resumed there.'
    );
    this.name = 'WorkerPausedError';
  }
}
