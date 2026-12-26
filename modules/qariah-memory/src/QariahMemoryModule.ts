import {NativeModule, requireNativeModule} from 'expo';

import type {
  HeapStats,
  IosExitRecord,
  IosFootprint,
  QariahMemoryModuleEvents,
} from './QariahMemory.types';

declare class QariahMemoryModule extends NativeModule<QariahMemoryModuleEvents> {
  /** Activate/deactivate the probe. Inert (no events, no reads) until true. */
  setEnabled(enabled: boolean): void;
  /** On-demand heap snapshot. {} on iOS/web. */
  getHeapStats(): HeapStats;
  /** @ai #301 — iOS only. phys_footprint and the jetsam headroom. */
  getFootprint?(): IosFootprint;
  /** @ai #301 — iOS only. The previous process's last sample, or {}. */
  takePreviousExit?(): IosExitRecord | Record<string, never>;
  /** @ai #301 — iOS only. Deletes that record after JS reported it. */
  clearPreviousExit?(): void;
}

export default requireNativeModule<QariahMemoryModule>('QariahMemory');
