import { create } from "zustand";
import type { DropHit } from "@/domain/subtaskDrop";

/**
 * The live subtask drag, shared by every surface that draws subtasks
 * (Subtask-Move-Spec §4.1, SM15). A drag can start in the Details panel and end
 * on a canvas box, so it cannot belong to either component; both read this to
 * draw the lifted row, the insertion line and the outlined box.
 */
export interface SubtaskDrag {
  fromId: string;
  subtaskId: string;
  fromIndex: number;
  title: string;
  x: number;
  y: number;
}

interface SubtaskDragState {
  drag: SubtaskDrag | null;
  target: DropHit | null;
}

export const useSubtaskDragStore = create<SubtaskDragState>(() => ({ drag: null, target: null }));
