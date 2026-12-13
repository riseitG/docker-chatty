// How much memory chat data takes. Node cannot measure single objects, so the
// sizes are estimated (checked against the real heap, see test/chat.test.mjs)
// and added up while data comes and goes, which costs next to nothing.

/** Per entry, including the place in its Map */
export const USER_SIZE = 150;
export const PROFILE_SIZE = 340;

const textSize = (text) => 24 + text.length * (/[^\x00-\xff]/.test(text) ? 2 : 1);

export function eventSize(e) {
  let size = 350;
  if (e.text) size += textSize(e.text);
  if (e.mid) size += 56;
  if (e.emotes) size += e.emotes.length * 150;
  if (e.users) size += e.users.length * 90;
  return size;
}

export const recentSize = (item) => 110 + (item.text ? textSize(item.text) : 0);

/**
 * A copy of a string that will be kept. Strings cut out of a longer one keep the
 * whole original in memory: here that would be everything Twitch sent with a
 * message, several times the size of the message itself.
 */
export function own(text) {
  return text && text.length > 12 ? Buffer.from(text).toString() : text;
}
