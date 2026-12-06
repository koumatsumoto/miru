// Match a single component representable through ordinary Win32 file APIs.
// An extension preserves a reserved basename; a following word does not.
export function isWindowsFileName(name: string): boolean {
  return (
    name.length > 0 &&
    !/[<>:"/\\|?*\uD800-\uDFFF]|[. ]$/u.test(name) &&
    ![...name].some((char) => char.charCodeAt(0) < 32) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/iu.test(name)
  );
}
