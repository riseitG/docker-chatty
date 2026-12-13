// Finds the messages of one person in the chat logs, newest first.
import fs from 'node:fs/promises';
import path from 'node:path';

const CHUNK = 256 * 1024;
const MAX_SCAN = 32 * 1024 * 1024; // per request, so that huge logs do not block for long
const MAX_ITEMS = 100;

const MESSAGE = /^\[([^\]]+)\] <([~&@!%$+^]*)([^>]*?)(?: \((\w+)\))?>(\*?) (.*)$/;
const BAN = /^\[([^\]]+)\] BAN: (.*)$/;

/** One log line -> {time, text, action} or {time, ban, duration}, or null if it is about someone else. */
export function parseEntry(line, login) {
  if (!line.toLowerCase().includes(login)) return null;
  const message = MESSAGE.exec(line);
  if (message) {
    const [, time, , name, realLogin, action, text] = message;
    return (realLogin ?? name).toLowerCase() === login ? { time, text, action: Boolean(action) } : null;
  }
  const ban = BAN.exec(line);
  // "anna (600s), bert, cora (5s) [reason]"
  const entry = ban && new RegExp(`(?:^|, )${login}(?: \\((\\d+)s\\))?(?=$|,| [[{])`, 'i').exec(ban[2]);
  return entry ? { time: ban[1], ban: true, duration: Number(entry[1]) || 0 } : null;
}

/** Log files of a channel, including those split by day, week or month, newest first. */
async function logFiles(dir, channel) {
  const names = (await fs.readdir(dir)).filter((name) => {
    const match = /^(?:\d{4}-\d\d-\d\d_)?#(\w+)\.log$/.exec(name);
    return match?.[1] === channel;
  });
  const files = await Promise.all(names.map(async (name) => {
    const { mtimeMs, size } = await fs.stat(path.join(dir, name));
    return { name, mtimeMs, size };
  }));
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? 1 : -1));
}

/**
 * Returns {items, cursor}: items from old to new, and where to continue with
 * older ones (null when everything was searched).
 */
export async function userHistory(dir, channel, login, cursor = null) {
  const files = await logFiles(dir, channel);
  let index = 0;
  let end = files[0]?.size ?? 0;
  if (cursor) {
    index = files.findIndex((f) => f.name === cursor.file);
    if (index < 0) return { items: [], cursor: null };
    end = Math.min(Math.max(0, Math.floor(Number(cursor.offset)) || 0), files[index].size);
  }

  const items = [];
  let budget = MAX_SCAN;
  while (index < files.length) {
    const handle = await fs.open(path.join(dir, files[index].name));
    try {
      let size = CHUNK;
      while (end > 0) {
        if (budget <= 0) return { items: items.reverse(), cursor: { file: files[index].name, offset: end } };
        const start = Math.max(0, end - size);
        const buffer = Buffer.alloc(end - start);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
        budget -= bytesRead;
        // Continue at the first complete line; what is before it belongs to the next chunk
        const newline = start === 0 ? -1 : buffer.indexOf(10);
        if (start > 0 && (newline < 0 || newline === buffer.length - 1)) {
          size *= 2; // a single line longer than the chunk
          continue;
        }
        size = CHUNK;
        let lineEnd = bytesRead;
        while (lineEnd > newline + 1) {
          const lineStart = lineEnd < 2 ? 0 : buffer.lastIndexOf(10, lineEnd - 2) + 1;
          const entry = parseEntry(buffer.toString('utf8', lineStart, lineEnd).trimEnd(), login);
          lineEnd = lineStart;
          if (entry && items.push(entry) >= MAX_ITEMS) {
            return { items: items.reverse(), cursor: { file: files[index].name, offset: start + lineStart } };
          }
        }
        end = start + newline + 1;
      }
    } finally {
      await handle.close();
    }
    index += 1;
    end = files[index]?.size ?? 0;
  }
  return { items: items.reverse(), cursor: null };
}
