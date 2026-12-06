import { isRasterMime, type Resource } from "../../shared/viewer-api";
export type ReadResource = (reference: string) => Promise<Resource>;
export interface ImageJob {
  node: HTMLImageElement;
  reference: string;
  alt: string;
}

async function readImage(reference: string, read: ReadResource): Promise<string | undefined> {
  try {
    const { mime, data } = await read(reference);
    if (isRasterMime(mime) && data) return `data:${mime};base64,${data}`;
  } catch {
    // Unavailable images stay readable as their alternative text.
  }
  return undefined;
}

export async function resolveImages(jobs: ImageJob[], read: ReadResource, active: () => boolean) {
  let remaining = 40;
  const loaded = new Map<string, string>();
  for (const { node, reference, alt } of jobs) {
    if (!active()) return;
    let src: string | undefined;
    // Limit rendered images, including repeated references, without re-reading their bytes.
    if (reference && !/^(?:[a-z][a-z\d+.-]*:|[/#])/iu.test(reference) && remaining-- > 0) {
      src = loaded.get(reference);
      if (src === undefined) {
        src = await readImage(reference, read);
        if (!active()) return;
        if (src !== undefined) loaded.set(reference, src);
      }
    }
    if (src !== undefined) node.src = src;
    else {
      const label = alt.trim() ? alt : "画像";
      node.replaceWith(node.ownerDocument.createTextNode(label + "（読み込めません）"));
    }
  }
}
