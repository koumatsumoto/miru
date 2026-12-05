import {
  readLineLocation,
  type Launch,
  type LineLocation,
  type ViewerInput,
  type ViewerOperation,
  type ViewContext,
} from "../shared/viewer-api";
import { ApiError, reconnect, request } from "./api";
import { canReadToken, readTab, writeTab, type TabStorage } from "./tab-storage";
import type { TabView } from "./tab-view";

export function createTabSession(
  grant: string | undefined,
  foregroundToken: string | undefined,
  storage: TabStorage,
) {
  const foreground = canReadToken(foregroundToken) ? foregroundToken : undefined;
  let pendingGrant = !foreground && canReadToken(grant) ? grant : undefined;
  const stored = grant === undefined ? readTab(storage) : {};
  const sameTab = !foreground || foreground === stored.token;
  let token = foreground ?? stored.token;
  let launch: Launch = (sameTab ? stored.launch : undefined) ?? {};
  const restoredView = sameTab ? stored.view : undefined;
  let connecting: Promise<string> | undefined;
  let pendingLocation: LineLocation | undefined;

  function session() {
    if (token) return Promise.resolve(token);
    if (connecting) return connecting;
    if (!pendingGrant) return Promise.reject(new Error(reconnect));
    connecting = request(pendingGrant, "connect", {})
      .then((result) => {
        if (
          !canReadToken(result.token) ||
          (result.target !== undefined && typeof result.target !== "string") ||
          typeof result.diff !== "boolean" ||
          (result.location !== undefined &&
            (!result.target || result.diff || !readLineLocation(result.location)))
        )
          throw new Error("Miruの接続情報を取得できませんでした。");
        token = result.token;
        pendingGrant = undefined;
        launch = {
          ...(result.target !== undefined && { target: result.target }),
          ...(result.diff && { diffMode: true }),
        };
        pendingLocation = readLineLocation(result.location);
        writeTab(storage, { token, launch });
        return token;
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 403) pendingGrant = undefined;
        throw error;
      })
      .finally(() => {
        connecting = undefined;
      });
    return connecting;
  }
  return {
    restoredView,
    rememberView(view: TabView) {
      if (token) writeTab(storage, { token, view });
    },
    async initialState() {
      const credential = await session();
      if (restoredView) return request(credential, "state", {}, restoredView.context);
      const state = await request(credential, "state", launch);
      // Only the first successful state takes the display location.
      // Failed reads can be retried, and the location never enters tab storage.
      const location = pendingLocation;
      pendingLocation = undefined;
      return location && state.selected ? { ...state, location } : state;
    },
    async api<K extends ViewerOperation>(
      op: K,
      input: ViewerInput<NoInfer<K>>,
      context?: ViewContext | null,
      signal?: AbortSignal,
    ) {
      return request(await session(), op, input, context, signal);
    },
  };
}

const grantInUrl = () => new URLSearchParams(location.hash.slice(1)).get("grant");
function takeGrant() {
  const grant = grantInUrl();
  if (grant === null) return undefined;
  // Keep the one-use capability out of history and tab storage.
  const clean = new URL(location.href);
  clean.hash = "";
  history.replaceState(null, "", clean.href);
  return grant;
}

export function openBrowserTab() {
  const foreground = document.querySelector<HTMLMetaElement>('meta[name="ev-session"]')?.content;
  const tab = createTabSession(takeGrant(), foreground, () => sessionStorage);
  // A new grant pasted into an existing tab starts a fresh launch at the same origin.
  window.addEventListener("hashchange", () => {
    const grant = grantInUrl();
    if (grant === null) return;
    if (!canReadToken(foreground) && canReadToken(grant)) location.reload();
    else takeGrant();
  });
  return tab;
}
