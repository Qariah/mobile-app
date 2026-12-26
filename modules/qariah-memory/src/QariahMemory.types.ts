// Qariah S35.2 — memory-pressure probe types.

/** A heap snapshot. All fields best-effort (a failed native read omits them).
 *  Android-only; iOS/web return {}. Sizes in MB unless noted. */
export interface HeapStats {
  /** Java/dalvik heap OOM ceiling (largeHeap raises this). */
  javaMaxMb?: number;
  javaTotalMb?: number;
  /** Used dalvik heap. Proximity to OOM = javaUsedMb / javaMaxMb. */
  javaUsedMb?: number;
  /** Debug.getMemoryInfo() composition split — the bitmap-vs-other discriminator. */
  summaryJavaHeapMb?: number;
  summaryGraphicsMb?: number;
  summaryNativeHeapMb?: number;
  summaryTotalPssMb?: number;
  summaryStackMb?: number;
  isLowRamDevice?: boolean;
  /** onTrimMemory level on a pressure event (10=RUNNING_LOW, 15=CRITICAL,
   *  80=COMPLETE, -1=onLowMemory). Absent on an on-demand getHeapStats() call. */
  trimLevel?: number;
}

/** @ai #301 / TECH_DEBT #196 — an iOS footprint reading (MB). {} on error,
 *  on Android and on web. `headroom_mb` (and so `limit_mb`) is absent where
 *  os_proc_available_memory() gives 0, for example on the simulator. */
export interface IosFootprint {
  /** phys_footprint from TASK_VM_INFO: the counter that jetsam uses. */
  footprint_mb?: number;
  /** The bytes left before the jetsam limit of the process, in MB. */
  headroom_mb?: number;
  /** footprint_mb + headroom_mb: the jetsam limit of the process. */
  limit_mb?: number;
}

/** @ai #301 — the last sample of the previous iOS process
 *  (modules/qariah-memory/ios/QariahExitProbe.swift). -1 = not measured. */
export interface IosExitRecord {
  v: 1;
  /** CFBundleVersion of that process. */
  build: string;
  /** launching | active | inactive | background | terminated. */
  state: string;
  /** Time from the process start to the last sample. */
  uptime_ms: number;
  footprint_mb: number;
  headroom_mb: number;
  peak_footprint_mb: number;
  min_headroom_mb: number;
  /** The age of a main-queue ping that had not run at the last sample. */
  main_stall_ms: number;
  max_main_stall_ms: number;
  memory_warnings: number;
  /** The headroom at the last memory warning. */
  warning_headroom_mb: number;
  samples: number;
}

export type QariahMemoryModuleEvents = {
  onMemoryPressure: (stats: HeapStats) => void;
};
