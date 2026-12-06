import { vi } from "vite-plus/test";

// Import this fixture before loading the server so Vitest installs the filesystem mock.
export const fileOpen = {
  afterOpen: undefined as ((target: string) => Promise<void>) | undefined,
};

export const directoryOpen = {
  afterOpen: undefined as ((target: string) => Promise<void>) | undefined,
};

export const fileStat = {
  beforeStat: undefined as ((target: string) => Promise<void>) | undefined,
};

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const beforeStat = fileStat.beforeStat;
      if (beforeStat && typeof args[0] === "string") await beforeStat(args[0]);
      return actual.stat(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const afterOpen = fileOpen.afterOpen;
      if (!afterOpen || typeof args[0] !== "string") return handle;
      try {
        await afterOpen(args[0]);
        return handle;
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
    opendir: async (...args: Parameters<typeof actual.opendir>) => {
      const handle = await actual.opendir(...args);
      const afterOpen = directoryOpen.afterOpen;
      if (!afterOpen || typeof args[0] !== "string") return handle;
      try {
        await afterOpen(args[0]);
        return handle;
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
  };
});
