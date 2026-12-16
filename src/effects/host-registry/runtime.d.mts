// Internal structural testing adapter; production resolves every field from the local OS.
export const runtime: {
  platform: () => NodeJS.Platform;
  [key: string]: any;
};
