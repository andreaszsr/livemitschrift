import { notebookPdfPlacement } from "./pdf.js";
import { textBoxLayout } from "./text-layout.js";
import type { NotePage } from "./notebook.js";

/** Space below the lowest annotation, in document units, so it does not touch the window edge. */
const CONTENT_MARGIN = 24;

/**
 * Height of the used part of a page in document units: the PDF slide and every
 * stroke, image and text box, for the "whole page" zoom. Annotations get a small
 * margin; a slide alone fits exactly. Null for a page without any content.
 */
export function pageContentHeight(page: Pick<NotePage, "height" | "background" | "strokes" | "images" | "texts">): number | null {
  let slide = 0, annotations = 0;
  if (page.background) {
    const placement = notebookPdfPlacement(page.background);
    slide = placement.y + placement.height;
  }
  for (const stroke of page.strokes) for (const point of stroke.points) annotations = Math.max(annotations, point.y + stroke.width / 2);
  for (const image of page.images ?? []) annotations = Math.max(annotations, image.y + image.height);
  for (const box of page.texts ?? []) annotations = Math.max(annotations, box.y + textBoxLayout(box).height);
  const height = Math.max(slide, annotations > 0 ? annotations + CONTENT_MARGIN : 0);
  return height > 0 ? Math.min(page.height, height) : null;
}
