const CHANGE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID = 255;
/** The archive directory's name, never a change's. */
const RESERVED = 'archive';

/** The OpenSpec change id `branch` maps to, or null when it maps to none worth looking up. */
export const changeIdOf = (branch: string | null): string | null => {
  if (branch === null) return null;
  const slash = branch.indexOf('/');
  const id = (slash < 0 ? branch : branch.slice(slash + 1)).replaceAll('_', '-').replaceAll(/-+/g, '-');
  return id.length <= MAX_ID && CHANGE_ID.test(id) && id !== RESERVED ? id : null;
};
