import { useMemo, useCallback } from "react";
import { isRecord } from "../../../shared/utils/duplicateUtils";
import { getTrackSlotOptions } from "../../../shared/utils/setUtils";
import { resolveTrackTrigger } from "../../../shared/midi/midiUtils";

type TrackLike = {
  id?: string | number | null;
  trackSlot?: number | null;
};

type GlobalMappingsLike = {
  input?: {
    noteMatchMode?: unknown;
  } | null;
  trackMappings?: unknown;
} | null;

export const useTrackSlots = (
  tracks: TrackLike[],
  globalMappings: GlobalMappingsLike,
  inputType: string,
  excludeTrackId: string | number | null = null
) => {
  const options = useMemo(() => {
    const mappings = globalMappings?.trackMappings;
    const byType = isRecord(mappings) ? mappings[inputType] : null;
    const mode = globalMappings?.input?.noteMatchMode === "exactNote" ? "exactNote" : "pitchClass";
    const byMode = inputType === "midi" && isRecord(byType) ? byType[mode] : null;
    const configured = isRecord(byMode) ? byMode : isRecord(byType) ? byType : {};
    return getTrackSlotOptions(tracks, configured, excludeTrackId);
  }, [tracks, globalMappings, inputType, excludeTrackId]);

  const getTrigger = useCallback(
    (trackSlot: number) => {
      const value = resolveTrackTrigger({ trackSlot }, inputType, globalMappings);
      return typeof value === "string" || typeof value === "number" ? value : "";
    },
    [globalMappings, inputType]
  );

  return { ...options, getTrigger };
};
