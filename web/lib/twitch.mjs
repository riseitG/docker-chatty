// Twitch login (device code flow: no client secret and no public URL needed)
// and sending of chat messages.
import { EventEmitter } from 'node:events';
import { readJson, writeJson } from './store.mjs';

const ID = 'https://id.twitch.tv/oauth2';
const API = 'https://api.twitch.tv/helix';
const SCOPE = 'user:write:chat';
const HOUR = 3_600_000;

/** An error whose message is meant for the person in front of the browser. */
export class UserError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const request = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });

/** Emits: change (login state) */
export class Twitch extends EventEmitter {
  #auth = null; // {access, refresh, login, userId}
  #refreshing = null;
  #attempt = 0;

  constructor({ clientId, file }) {
    super();
    this.clientId = clientId;
    this.file = file;
    this.pending = null; // {code, url} while waiting for the user
    this.error = '';
    if (clientId) this.#auth = readJson(file, null);
    // Twitch requires apps to validate their token hourly
    setInterval(() => this.validate(), HOUR).unref();
  }

  get state() {
    return {
      configured: Boolean(this.clientId),
      login: this.#auth?.login ?? null,
      pending: this.pending,
      error: this.error,
    };
  }

  #post(path, params) {
    return request(`${ID}/${path}`, {
      method: 'POST',
      body: new URLSearchParams({ client_id: this.clientId, ...params }),
    });
  }

  #save(auth) {
    this.#auth = auth;
    writeJson(this.file, auth, 0o600);
    this.emit('change');
  }

  async startLogin() {
    if (!this.clientId) throw new UserError('TWITCH_CLIENT_ID is not set.');
    const attempt = ++this.#attempt;
    this.error = '';
    const res = await this.#post('device', { scopes: SCOPE });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new UserError(`Twitch rejected the login request: ${data.message ?? res.status}`);
    if (attempt !== this.#attempt) return;
    this.pending = { code: data.user_code, url: data.verification_uri };
    this.emit('change');
    this.#poll(attempt, data).catch((err) => this.#loginFailed(attempt, err.message));
  }

  #loginFailed(attempt, message) {
    if (attempt !== this.#attempt) return;
    this.pending = null;
    this.error = message;
    this.emit('change');
  }

  async #poll(attempt, { device_code, interval, expires_in }) {
    const until = Date.now() + expires_in * 1000;
    while (Date.now() < until) {
      await sleep((interval || 5) * 1000);
      if (attempt !== this.#attempt) return;
      let res;
      let data;
      try {
        res = await this.#post('token', {
          scopes: SCOPE,
          device_code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        });
        data = await res.json();
      } catch {
        continue; // network hiccup, keep polling
      }
      if (attempt !== this.#attempt) return;
      if (res.ok) {
        const user = await this.#lookup(data.access_token);
        if (attempt !== this.#attempt) return;
        this.pending = null;
        this.#save({ access: data.access_token, refresh: data.refresh_token, ...user });
        return;
      }
      if (res.status < 500 && data.message !== 'authorization_pending') {
        throw new Error(`Login failed: ${data.message}`);
      }
    }
    throw new Error('The login code has expired.');
  }

  async #lookup(token) {
    const res = await request(`${ID}/validate`, { headers: { Authorization: `OAuth ${token}` } });
    if (!res.ok) throw Object.assign(new Error(`Token check failed (${res.status})`), { status: res.status });
    const data = await res.json();
    return { login: data.login, userId: data.user_id };
  }

  async validate() {
    if (!this.#auth) return;
    try {
      await this.#lookup(this.#auth.access);
    } catch (err) {
      if (err.status === 401) await this.#refresh().catch((e) => console.error(`Twitch: ${e.message}`));
    }
  }

  /** Refresh tokens are single use, so concurrent callers share one request. */
  #refresh() {
    this.#refreshing ??= (async () => {
      const before = this.#auth;
      if (!before) return;
      const res = await this.#post('token', { grant_type: 'refresh_token', refresh_token: before.refresh });
      const data = await res.json().catch(() => ({}));
      if (this.#auth !== before) return; // logged out meanwhile
      if (res.status === 400 || res.status === 401) {
        this.error = 'The Twitch login has expired. Please log in again.';
        this.#save(null);
        throw new UserError(this.error);
      }
      if (!res.ok) throw new UserError(`The Twitch login could not be renewed (${res.status}).`);
      this.#save({ ...before, access: data.access_token, refresh: data.refresh_token });
    })().finally(() => { this.#refreshing = null; });
    return this.#refreshing;
  }

  async logout() {
    this.#attempt++;
    this.pending = null;
    this.error = '';
    const token = this.#auth?.access;
    this.#save(null);
    if (token) await this.#post('revoke', { token }).catch(() => {});
  }

  #sendRequest(roomId, message) {
    if (!this.#auth) throw new UserError('Log in with Twitch to write in chat.');
    return request(`${API}/chat/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.#auth.access}`,
        'Client-Id': this.clientId,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ broadcaster_id: roomId, sender_id: this.#auth.userId, message }),
    });
  }

  async send(roomId, message) {
    let res = await this.#sendRequest(roomId, message);
    if (res.status === 401) {
      await this.#refresh();
      res = await this.#sendRequest(roomId, message);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new UserError(`Message not sent: ${data.message ?? res.status}`);
    const result = data.data?.[0];
    if (!result?.is_sent) {
      throw new UserError(`Message not sent: ${result?.drop_reason?.message ?? 'rejected by Twitch'}`);
    }
  }
}
