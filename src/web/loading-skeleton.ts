export const skeletonDelay = 160;

export function createLoadingSkeleton() {
  const skeleton = document.createElement("div");
  skeleton.className = "loading-skeleton";
  skeleton.setAttribute("aria-hidden", "true");
  skeleton.append(
    document.createElement("span"),
    document.createElement("span"),
    document.createElement("span"),
  );
  return skeleton;
}
