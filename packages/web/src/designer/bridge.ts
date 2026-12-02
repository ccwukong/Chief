/** Link between the designer's canvas and the assistant panel (9.65); an applied change lands on the canvas and autosave stores it. */
export interface DesignerBridge {
  /** The canvas as it would be saved now (valid or not). */
  snapshot(): { definition: any; baseDir: string };
  /** Steps without a position keep their canvas position, or are placed beside the others. */
  apply(definition: any, note: string): void;
}

let current: DesignerBridge | null = null;

export const designerBridge = {
  get: () => current,
  set(b: DesignerBridge | null) { current = b; },
};
