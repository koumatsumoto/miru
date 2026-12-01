import { isRasterMime, type Resource } from "../../shared/viewer-api";
export type ReadResource = (reference: string) => Promise<Resource>;
export interface ImageJob {
  node: HTMLImageElement;
  reference: string;
  alt: string;
}

export async function resolveImages(jobs: ImageJob[], read: ReadResource, active: () => boolean) {
  let remaining = 40;
  for (const { node, reference, alt } of jobs) {
    if (!active()) return;
    try {
      if (!reference || /^(?:[a-z][a-z\d+.-]*:|[/#])/iu.test(reference) || remaining-- <= 0)
        throw new Error("Image unavailable");
      const data = await read(reference);
      if (!active()) return;
      if (!isRasterMime(data.mime) || !data.data) throw new Error("Image unavailable");
      node.src = "data:" + data.mime + ";base64," + data.data;
    } catch {
      if (!active()) return;
      const label = alt.trim() ? alt : "画像";
      node.replaceWith(node.ownerDocument.createTextNode(label + "（読み込めません）"));
    }
  }
}
