// Login and user management, same model as docker-TwitchDownloader:
// - The admin comes from WEB_USERNAME / WEB_PASSWORD and can only be changed there,
//   so nobody can lock themselves out. Without it, the login is disabled.
// - Further users are created on the website and stored in users.json (scrypt hashes).
// - Sessions are signed cookies bound to a per-user "version". Changing a password or
//   role, disabling or deleting a user ends all sessions of that user.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJson, writeJson } from './store.mjs';
import { UserError } from './twitch.mjs';

const scrypt = promisify(crypto.scrypt);
const MAX_FAILS = 5;
const FAIL_WINDOW = 15 * 60_000;
const MIN_PASSWORD = 8;
const ROLES = ['admin', 'user'];

export const REMEMBER_SECONDS = 30 * 24 * 3600;
export const SESSION_SECONDS = 12 * 3600;

const sha256 = (text) => crypto.createHash('sha256').update(text).digest();
const same = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));
const newVersion = () => crypto.randomBytes(8).toString('hex');

async function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: (await scrypt(password, salt, 32)).toString('hex') };
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new UserError(`The password must have at least ${MIN_PASSWORD} characters.`);
  }
}

export class Accounts {
  #users; // lower case name -> {username, role, disabled, version, created, lastLogin, password}
  #key;
  #fails = new Map(); // ip -> times of failed attempts
  #queue = Promise.resolve();
  #dummy = hashPassword('-');

  constructor({ dir, username = '', password = '', failDelay = 1000 }) {
    this.admin = username && password ? {
      username,
      role: 'admin',
      builtin: true,
      key: '',
      version: sha256(`${username}\0${password}`).toString('hex').slice(0, 16),
    } : null;
    this.adminPassword = password;
    this.failDelay = failDelay;
    this.file = path.join(dir, 'users.json');
    this.#users = new Map(readJson(this.file, []).map((u) => [u.username.toLowerCase(), u]));

    const keyFile = path.join(dir, 'secret.key');
    if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32), { mode: 0o600 });
    this.#key = fs.readFileSync(keyFile);
  }

  get enabled() { return Boolean(this.admin); }

  /** "key" names the data of a user. The admin has the same data as with the login disabled. */
  get(name) {
    const key = String(name ?? '').toLowerCase();
    if (this.admin && key === this.admin.username.toLowerCase()) return this.admin;
    const user = this.#users.get(key);
    return user ? { ...user, builtin: false, key } : null;
  }

  #save() {
    writeJson(this.file, [...this.#users.values()], 0o600);
  }

  static public({ username, role, builtin, disabled, created, lastLogin }) {
    return { username, role, builtin: Boolean(builtin), disabled: Boolean(disabled), created, lastLogin };
  }

  list() {
    const users = [...this.#users.keys()].sort().map((key) => this.get(key)).filter((u) => !u.builtin);
    return [this.admin, ...users].filter(Boolean).map(Accounts.public);
  }

  async create({ username, password, role = 'user' }) {
    const name = String(username ?? '').trim();
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(name)) {
      throw new UserError('User names have 2 to 32 characters: letters, digits and . _ -');
    }
    if (!ROLES.includes(role)) throw new UserError('Unknown role.');
    checkPassword(password);
    const hash = await hashPassword(password);
    if (this.get(name)) throw new UserError('This user already exists.');
    this.#users.set(name.toLowerCase(), {
      username: name,
      role,
      disabled: false,
      version: newVersion(),
      created: Date.now(),
      lastLogin: null,
      password: hash,
    });
    this.#save();
  }

  #editable(name) {
    const user = this.get(name);
    if (!user) throw new UserError('This user does not exist.');
    if (user.builtin) throw new UserError('This admin can only be changed in the Docker settings.');
    return this.#users.get(user.key);
  }

  async update(name, { password, role, disabled }) {
    this.#editable(name);
    let hash;
    if (password !== undefined) {
      checkPassword(password);
      hash = await hashPassword(password);
    }
    if (role !== undefined && !ROLES.includes(role)) throw new UserError('Unknown role.');
    const user = this.#editable(name); // may have been deleted while hashing
    if (hash) user.password = hash;
    if (role !== undefined) user.role = role;
    if (disabled !== undefined) user.disabled = Boolean(disabled);
    user.version = newVersion();
    this.#save();
  }

  delete(name) {
    this.#editable(name);
    this.#users.delete(String(name).toLowerCase());
    this.#save();
  }

  async changeOwnPassword(user, current, password) {
    this.#editable(user.username);
    if (!await this.#verify(user.username, current)) throw new UserError('The current password is wrong.');
    await this.update(user.username, { password });
  }

  async #verify(name, password) {
    const user = this.get(name);
    if (user?.builtin) return same(String(password ?? ''), this.adminPassword) ? user : null;
    // Unknown names take as long as known ones, so names cannot be guessed by timing
    const stored = user?.password ?? await this.#dummy;
    const { hash } = await hashPassword(String(password ?? ''), stored.salt);
    return user && !user.disabled && same(hash, stored.hash) ? user : null;
  }

  // --- Login -----------------------------------------------------------------

  /** Recent failures of this address. Throws when there were too many. */
  #recentFails(ip) {
    const now = Date.now();
    for (const [key, times] of this.#fails) {
      const recent = times.filter((t) => now - t < FAIL_WINDOW);
      if (recent.length) this.#fails.set(key, recent);
      else this.#fails.delete(key);
    }
    const fails = this.#fails.get(ip) ?? [];
    if (fails.length >= MAX_FAILS) {
      const minutes = Math.ceil((fails[0] + FAIL_WINDOW - now) / 60_000);
      throw new UserError(`Too many failed attempts. Try again in ${minutes} minutes.`);
    }
    return fails;
  }

  /** Attempts run one after the other, and failures take a second: that throttles guessing. */
  async login(ip, name, password) {
    this.#recentFails(ip); // do not queue up behind others just to be refused
    const attempt = this.#queue.then(async () => {
      const fails = this.#recentFails(ip);
      const user = await this.#verify(name, password);
      if (!user) {
        this.#fails.set(ip, [...fails, Date.now()]);
        console.log(`Login failed from ${ip} (user ${JSON.stringify(String(name ?? '').slice(0, 40))})`);
        await new Promise((r) => setTimeout(r, this.failDelay));
        throw new UserError('Wrong user name or password.');
      }
      this.#fails.delete(ip);
      if (!user.builtin) {
        this.#users.get(user.key).lastLogin = Date.now();
        this.#save();
      }
      console.log(`Login: ${user.username} from ${ip}`);
      return user;
    });
    this.#queue = attempt.catch(() => {});
    return attempt;
  }

  // --- Sessions --------------------------------------------------------------

  #sign(payload, version) {
    return crypto.createHmac('sha256', this.#key).update(`${payload}.${version}`).digest('base64url');
  }

  token(name, seconds) {
    const expires = Math.floor(Date.now() / 1000) + seconds;
    const payload = `${Buffer.from(name).toString('base64url')}.${expires}`;
    return `${payload}.${this.#sign(payload, this.get(name).version)}`;
  }

  fromToken(token) {
    const [name, expires, signature] = String(token ?? '').split('.');
    if (!signature || !(Number(expires) > Date.now() / 1000)) return null;
    const user = this.get(Buffer.from(name, 'base64url').toString());
    if (!user || user.disabled) return null;
    return same(signature, this.#sign(`${name}.${expires}`, user.version)) ? user : null;
  }
}
