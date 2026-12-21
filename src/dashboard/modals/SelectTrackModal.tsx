import { useEffect, useState } from "react";
import { useIPCListener, useIPCSend } from "../core/hooks/useIPC";
import { FaPlus, FaEdit, FaTrash, FaClone, FaSpinner } from "react-icons/fa";
import { Modal } from "../shared/Modal";
import { SortableWrapper } from "../shared/SortableWrapper";
import { SortableList, arrayMove } from "../shared/SortableList";
import { ModalHeader } from "../components/ModalHeader";
import { ModalFooter } from "../components/ModalFooter";
import { Button } from "../components/Button";
import { RadioButton } from "../components/FormInputs";
import { randomIdSuffix, updateActiveSet } from "../core/utils";
import { getActiveSetTracks, getTrackSlotOptions } from "../../shared/utils/setUtils";
import { EditTrackModal } from "./EditTrackModal";
import { deleteRecordingsForTracks } from "../../shared/json/recordingUtils";
import {
  duplicateName,
  duplicateTrack,
  copyRecordingEntries,
} from "../../shared/utils/duplicateUtils";
import {
  parsePitchClass,
  pitchClassToName,
  resolveTrackTrigger,
} from "../../shared/midi/midiUtils";
import type { AudioCaptureState } from "../core/hooks/useDashboardAudioCapture";
import type { FileAudioState } from "../core/hooks/useDashboardFileAudio";

type Track = {
  id: string | number;
  name: string;
  modules?: Array<{ disabled?: boolean }>;
};

type Preparation = { trackId: string | number; ready: boolean };

type SortableTrackItemProps = {
  track: Track;
  preparation: Preparation | null;
  onPrepare: (id: string | number) => void;
  trackIndex: number;
  activeTrackId: string | number | null;
  inputType: string;
  globalMappings: Record<string, unknown>;
  onTrackSelect: (id: string | number) => void;
  onEdit: (index: number) => void;
  onDuplicate: (index: number) => void;
  onDelete: (index: number) => void;
};

const SortableTrackItem = ({
  track,
  trackIndex,
  preparation,
  onPrepare,
  activeTrackId,
  inputType,
  globalMappings,
  onTrackSelect,
  onEdit,
  onDuplicate,
  onDelete,
}: SortableTrackItemProps) => {
  const canPrepare = track.modules?.some((module) => !module.disabled);
  const trackPreparation = preparation?.trackId === track.id ? preparation : null;
  const preparing = trackPreparation?.ready === false;
  const status =
    activeTrackId === track.id ? "Playing" : trackPreparation?.ready ? "Prepared" : null;
  return (
    <SortableWrapper id={track.id}>
      {({ dragHandleProps, isDragging: _isDragging }) => (
        <div className="flex items-center gap-2 py-2">
          <span aria-hidden="true" className="text-neutral-500 text-[11px] tabular-nums">
            {String(trackIndex + 1).padStart(2, "0")}
          </span>
          <span className="text-neutral-300 cursor-move text-md" {...dragHandleProps}>
            {"\u2261"}
          </span>
          <RadioButton
            id={`track-${track.id}`}
            name="track-visibility"
            checked={activeTrackId === track.id}
            onChange={() => onTrackSelect(track.id)}
          />
          <label
            htmlFor={`track-${track.id}`}
            title={track.name}
            className={`uppercase cursor-pointer text-[11px] font-mono flex-1 min-w-0 break-words ${
              activeTrackId === track.id ? "text-neutral-300" : "text-neutral-400"
            }`}
          >
            {(() => {
              const rawTrigger = resolveTrackTrigger(track, inputType, globalMappings);
              const trigger =
                inputType === "midi" &&
                rawTrigger !== "" &&
                rawTrigger !== null &&
                rawTrigger !== undefined
                  ? (() => {
                      const inputUnknown = (globalMappings as Record<string, unknown>)?.input;
                      const noteMatchMode =
                        typeof inputUnknown === "object" &&
                        inputUnknown !== null &&
                        (inputUnknown as Record<string, unknown>)?.noteMatchMode === "exactNote"
                          ? "exactNote"
                          : "pitchClass";
                      if (noteMatchMode === "exactNote") return String(rawTrigger);
                      const pc =
                        typeof rawTrigger === "number" ? rawTrigger : parsePitchClass(rawTrigger);
                      if (pc === null) return String(rawTrigger);
                      return pitchClassToName(pc) || String(pc);
                    })()
                  : rawTrigger;
              return trigger !== "" && trigger !== null && trigger !== undefined
                ? `${track.name} [${trigger}]`
                : `${track.name}`;
            })()}
          </label>
          <div className="flex h-6 w-20 shrink-0 items-center justify-center whitespace-nowrap font-mono text-[11px]">
            {status ? (
              <span
                role="status"
                aria-label={`${track.name} ${status.toLowerCase()}`}
                className={status === "Playing" ? "text-neutral-200" : "text-neutral-400"}
              >
                <span aria-hidden="true">{status === "Playing" ? "● " : "○ "}</span>
                {status}
              </span>
            ) : (
              <button
                type="button"
                aria-label={`Prepare ${track.name}`}
                aria-busy={preparing}
                title={
                  canPrepare ? "Prepare without switching" : "Enable a module to prepare this track"
                }
                disabled={!canPrepare || preparing}
                onClick={() => onPrepare(track.id)}
                className={`inline-flex h-full w-16 items-center justify-center border border-neutral-700 text-neutral-300 enabled:hover:border-neutral-400 ${canPrepare ? "" : "opacity-30"}`}
              >
                {preparing ? <FaSpinner aria-hidden="true" className="animate-spin" /> : "Prepare"}
              </button>
            )}
          </div>
          <button
            onClick={() => onEdit(trackIndex)}
            className="text-neutral-500 hover:text-neutral-300 text-[11px]"
            data-testid="edit-track"
            aria-label="Edit track"
          >
            <FaEdit />
          </button>
          <button
            onClick={() => onDuplicate(trackIndex)}
            className="text-neutral-500 hover:text-neutral-300 text-[11px]"
            data-testid="duplicate-track"
            aria-label="Duplicate track"
            title="Duplicate track"
          >
            <FaClone />
          </button>
          <button
            onClick={() => onDelete(trackIndex)}
            className="text-neutral-500 hover:text-red-500 text-[11px]"
            data-testid="delete-track"
            aria-label="Delete track"
          >
            <FaTrash />
          </button>
        </div>
      )}
    </SortableWrapper>
  );
};

type UserData = {
  config?: {
    input?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

type SelectTrackModalProps = {
  isOpen: boolean;
  onClose: () => void;
  userData: UserData;
  setUserData: (updater: unknown) => void;
  activeTrackId: string | number | null;
  setActiveTrackId: (id: string | number | null) => void;
  activeSetId: string | null;
  setRecordingData: (updater: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
  audioCaptureState: AudioCaptureState;
  fileAudioState: FileAudioState;
  onCreateTrack: () => void;
  onConfirmDelete: (message: string, onConfirm: () => void) => void;
};

export const SelectTrackModal = ({
  isOpen,
  onClose,
  userData,
  setUserData,
  activeTrackId,
  setActiveTrackId,
  activeSetId,
  setRecordingData,
  onCreateTrack,
  onConfirmDelete,
  audioCaptureState,
  fileAudioState,
}: SelectTrackModalProps) => {
  const sendToProjector = useIPCSend();
  const [preparation, setPreparation] = useState<Preparation | null>(null);
  useIPCListener("from-projector", (_event, data) => {
    if (!isOpen || !data || typeof data !== "object") return;
    const message = data as { type?: string; props?: Partial<Preparation> };
    if (message.type !== "track-preparation") return;
    const id = message.props?.trackId;
    setPreparation(
      typeof id === "number" || typeof id === "string"
        ? { trackId: id, ready: message.props?.ready === true }
        : null
    );
  });
  useEffect(() => {
    setPreparation(null);
    if (isOpen) sendToProjector("track-preparation-query");
  }, [isOpen, activeSetId, sendToProjector]);

  const [editingTrackIndex, setEditingTrackIndex] = useState<number | null>(null);

  const tracks = getActiveSetTracks(userData, activeSetId);
  const inputType = userData?.config?.input?.type || "midi";
  const globalMappings = userData?.config || {};

  const handleTrackSelect = (trackId: string | number) => {
    setActiveTrackId(trackId);
    onClose();
  };

  const handleDuplicateTrack = (trackIndex: number) => {
    const track = tracks[trackIndex];
    if (!track) return;

    const [freeSlot] = getTrackSlotOptions(tracks).availableSlots;
    const newTrackId = `track_${Date.now()}_${randomIdSuffix()}`;
    const newTrack = duplicateTrack(track as unknown as Record<string, unknown>, {
      newId: newTrackId,
      name: duplicateName(
        String(track.name || ""),
        (tracks as Array<{ name?: unknown }>).map((t) => String(t.name || ""))
      ),
      trackSlot: freeSlot,
      makeModuleId: () => `inst_${Date.now()}_${randomIdSuffix()}`,
    });

    updateActiveSet(setUserData, activeSetId, (activeSet) => {
      const tracksUnknown = (activeSet as Record<string, unknown>).tracks;
      if (Array.isArray(tracksUnknown)) {
        tracksUnknown.splice(trackIndex + 1, 0, newTrack);
      }
    });

    setRecordingData((prev) => copyRecordingEntries(prev, { [String(track.id)]: newTrackId }));
  };

  const handleDeleteTrack = (trackIndex: number) => {
    const track = tracks[trackIndex];
    if (!track) return;

    onConfirmDelete(`Are you sure you want to delete track "${track.name}"?`, () => {
      updateActiveSet(setUserData, activeSetId, (activeSet) => {
        const tracksUnknown = (activeSet as Record<string, unknown>).tracks;
        if (Array.isArray(tracksUnknown)) {
          tracksUnknown.splice(trackIndex, 1);
        }
      });

      setRecordingData((prev) => deleteRecordingsForTracks(prev, [track.id]));

      if (activeTrackId === track.id) {
        const remainingTracks = tracks.filter((t, idx) => idx !== trackIndex);
        if (remainingTracks.length > 0) {
          setActiveTrackId(remainingTracks[0].id);
        } else {
          setActiveTrackId(null);
        }
      }
    });
  };

  if (!isOpen) return null;

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} size="medium">
        <ModalHeader title="TRACKS" onClose={onClose} />

        <div className="flex flex-col gap-4">
          <div>
            <div className="pl-6">
              <div className="opacity-50 text-[11px] mb-1 font-mono">Select Active Track:</div>
            </div>
            <div className="pl-6">
              <div className="pl-6">
                {tracks.length === 0 ? (
                  <div className="text-neutral-500 text-[11px] font-mono py-2">
                    No tracks in this set
                  </div>
                ) : (
                  <SortableList
                    items={tracks}
                    onReorder={(oldIndex: number, newIndex: number) => {
                      updateActiveSet(setUserData, activeSetId, (activeSet) => {
                        const tracksUnknown = (activeSet as Record<string, unknown>).tracks;
                        if (Array.isArray(tracksUnknown)) {
                          (activeSet as Record<string, unknown>).tracks = arrayMove(
                            tracksUnknown,
                            oldIndex,
                            newIndex
                          );
                        }
                      });
                    }}
                  >
                    <div className="flex flex-col gap-2">
                      {tracks.map((track, trackIndex) => (
                        <SortableTrackItem
                          key={track.id}
                          track={track}
                          trackIndex={trackIndex}
                          preparation={preparation}
                          onPrepare={(trackId) => sendToProjector("track-prepare", { trackId })}
                          activeTrackId={activeTrackId}
                          inputType={String(inputType)}
                          globalMappings={globalMappings}
                          onTrackSelect={handleTrackSelect}
                          onEdit={setEditingTrackIndex}
                          onDuplicate={handleDuplicateTrack}
                          onDelete={handleDeleteTrack}
                        />
                      ))}
                    </div>
                  </SortableList>
                )}
              </div>
            </div>
          </div>
        </div>

        <ModalFooter>
          <Button onClick={onCreateTrack} icon={<FaPlus />}>
            Create Track
          </Button>
        </ModalFooter>
      </Modal>

      {editingTrackIndex !== null && (
        <EditTrackModal
          isOpen={true}
          onClose={() => setEditingTrackIndex(null)}
          trackIndex={editingTrackIndex}
          inputConfig={userData.config?.input || {}}
          audioCaptureState={audioCaptureState}
          fileAudioState={fileAudioState}
        />
      )}
    </>
  );
};
