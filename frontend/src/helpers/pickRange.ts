/**
 * The files a click affects: everything between the last pick and this one for
 * a shift-click, or just the clicked file when there is no usable last pick.
 */
export const pickRange = (
  visibleIds: string[],
  lastId: string | undefined,
  id: string,
): string[] => {
  const from = lastId === undefined ? -1 : visibleIds.indexOf(lastId);
  const to = visibleIds.indexOf(id);
  if (from < 0 || to < 0) return [id];
  return visibleIds.slice(Math.min(from, to), Math.max(from, to) + 1);
};
