/**
 * Talking to the plugin host program (see src-tauri/src/plugins.rs and the host's protocol.rs):
 * starting it, sending it commands, and waiting for the replies that answer them.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { logEvent } from '../bridge.ts';
import type { PluginEvent } from './routing.ts';

/** An instrument found in a .clap file (or the reason the file could not be read). */
export interface FoundPlugin {
  path: string;
  id?: string;
  name?: string;
  vendor?: string;
  features?: string[];
  error?: string;
}

interface Reply {
  reply?: string;
  id?: number;
  error?: string | null;
  [k: string]: unknown;
}

type Waiter = { kind: string; id?: number; done: (r: Reply) => void };

export class PluginHost {
  private waiters: Waiter[] = [];
  private started: Promise<void> | null = null;
  private listening = false;
  /** The speaker's delay the host last reported (ms). */
  latencyMs = 0;
  /** Called when the host stops on its own (a plugin crashed it). */
  onExit: (lastScan: string) => void = () => {};
  /** Called when the player closes a plugin's window. */
  onWindowClosed: (id: number) => void = () => {};

  get running(): boolean {
    return this.started !== null;
  }

  private async listenOnce(): Promise<void> {
    if (this.listening) return;
    this.listening = true;
    await listen<Reply>('plugin-host', (e) => this.received(e.payload));
    await listen<{ lastScan: string }>('plugin-host-exit', (e) => {
      this.started = null;
      for (const w of this.waiters.splice(0)) w.done({ reply: w.kind, error: 'The plugin host stopped.' });
      this.onExit(e.payload.lastScan);
    });
  }

  private received(r: Reply): void {
    if (r.reply === 'latency' && typeof r.ms === 'number') this.latencyMs = r.ms;
    if (r.reply === 'gui' && r.open === false && typeof r.id === 'number') this.onWindowClosed(r.id);
    if (r.reply === 'ready') {
      if (r.error) logEvent('warn', `plugin host: ${String(r.error)}`);
    }
    const i = this.waiters.findIndex((w) => w.kind === r.reply && (w.id === undefined || w.id === r.id));
    if (i >= 0) this.waiters.splice(i, 1)[0]!.done(r);
  }

  private wait(kind: string, id?: number, timeoutMs = 30000): Promise<Reply> {
    return new Promise((resolve) => {
      const w: Waiter = { kind, ...(id !== undefined && { id }), done: resolve };
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          resolve({ reply: kind, error: 'The plugin host did not answer.' });
        }
      }, timeoutMs);
    });
  }

  /** Start the host if it is not running; rejects if it cannot open the speaker. */
  start(): Promise<void> {
    this.started ??= (async () => {
      await this.listenOnce();
      const ready = this.wait('ready', undefined, 15000);
      await invoke('plugin_host_start');
      const r = await ready;
      if (r.error) throw new Error(String(r.error));
    })().catch((e: unknown) => {
      this.started = null;
      throw e;
    });
    return this.started;
  }

  private cmd(msg: Record<string, unknown>): Promise<void> {
    return invoke('plugin_host_send', { msg });
  }

  async scan(paths: string[]): Promise<FoundPlugin[]> {
    await this.start();
    const r = this.wait('scan', undefined, 120000);
    await this.cmd({ cmd: 'scan', paths });
    const reply = await r;
    if (reply.error) throw new Error(reply.error);
    return (reply.plugins as FoundPlugin[] | undefined) ?? [];
  }

  /** Make instance `id`; resolves to its name, or rejects with the reason. */
  async load(id: number, path: string, plugin: string): Promise<{ name: string; gui: boolean }> {
    await this.start();
    const r = this.wait('load', id, 60000);
    await this.cmd({ cmd: 'load', id, path, plugin });
    const reply = await r;
    if (reply.error) throw new Error(reply.error);
    return { name: String(reply.name), gui: reply.gui === true };
  }

  async unload(id: number): Promise<void> {
    if (this.running) await this.cmd({ cmd: 'unload', id });
  }

  async showWindow(id: number, title: string): Promise<void> {
    const r = this.wait('gui', id, 30000);
    await this.cmd({ cmd: 'gui', id, show: true, title });
    const reply = await r;
    if (reply.error) throw new Error(reply.error);
  }

  /** The instance's sound (base64), or null if it cannot save one. */
  async save(id: number): Promise<string | null> {
    if (!this.running) return null;
    const r = this.wait('state', id, 10000);
    await this.cmd({ cmd: 'save', id });
    const reply = await r;
    return typeof reply.data === 'string' ? reply.data : null;
  }

  async restore(id: number, data: string): Promise<void> {
    const r = this.wait('restore', id, 10000);
    await this.cmd({ cmd: 'restore', id, data });
    const reply = await r;
    if (reply.error) throw new Error(reply.error);
  }

  events(ev: PluginEvent[]): Promise<void> {
    return invoke('plugin_host_events', { events: ev });
  }

  panic(): void {
    if (this.running) void this.cmd({ cmd: 'panic' }).catch(() => undefined);
  }

  async stop(): Promise<void> {
    this.started = null;
    await invoke('plugin_host_stop');
  }
}

export const pluginFiles = () => invoke<string[]>('plugin_files');
