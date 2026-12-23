/** A save file that cannot be written or read. The message is meant for the person who sees it. */
export class SaveError extends Error {
  override name = 'SaveError'
}
