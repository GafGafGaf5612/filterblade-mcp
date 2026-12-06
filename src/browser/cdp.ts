import WebSocket from "ws";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export type CdpEvent = {method: string; params: unknown};

export class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<string, Array<(params: unknown) => void>>();
  private closed = false;

  private constructor(
    private readonly socket: WebSocket,
    private readonly defaultTimeoutMs: number,
  ) {
    socket.on("message", (data) => this.onMessage(data.toString()));
    socket.on("close", () => this.onClose());
    socket.on("error", () => this.onClose());
  }

  get isClosed(): boolean {
    return this.closed;
  }

  static async connect(webSocketUrl: string, timeoutMs = 10_000): Promise<CdpConnection> {
    const socket = new WebSocket(webSocketUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("CDP_CONNECT_TIMEOUT"));
      }, timeoutMs);
      socket.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        socket.close();
        reject(new Error(`CDP_CONNECT_FAILED: ${String(error)}`));
      });
    });
    const connection = new CdpConnection(socket, timeoutMs);
    await connection.send("Runtime.enable");
    return connection;
  }

  private onMessage(raw: string): void {
    let message: {id?: number; method?: string; params?: unknown; error?: {message?: string}; result?: unknown};
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.id != null) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(`CDP_ERROR: ${message.error.message ?? JSON.stringify(message.error)}`));
      else pending.resolve(message.result);
      return;
    }
    if (message.method) {
      for (const handler of this.handlers.get(message.method) ?? []) handler(message.params);
    }
  }

  private rejectPending(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("CDP_DISCONNECTED"));
    }
    this.pending.clear();
  }

  private onClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending();
  }

  send<T>(method: string, params: object = {}, timeoutMs = this.defaultTimeoutMs): Promise<T> {
    if (this.closed) return Promise.reject(new Error("CDP_DISCONNECTED"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP_TIMEOUT: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {resolve: resolve as (value: unknown) => void, reject, timer});
      this.socket.send(JSON.stringify({id, method, params}));
    });
  }

  async evaluate<T = unknown>(expression: string, timeoutMs?: number): Promise<T> {
    const result = (await this.send<{
      result: {value?: T};
      exceptionDetails?: {text?: string; exception?: {description?: string}};
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
      includeCommandLineAPI: true,
    }, timeoutMs)) as {result: {value?: T}; exceptionDetails?: {text?: string; exception?: {description?: string}}};
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "unknown";
      throw new Error(`CDP_EVALUATION_FAILED: ${description}`);
    }
    return result.result.value as T;
  }

  async callFunctionOn<T = unknown>(
    objectId: string,
    functionDeclaration: string,
    args: unknown[],
    timeoutMs?: number,
  ): Promise<T> {
    const result = (await this.send<{
      result: {value?: T};
      exceptionDetails?: {text?: string; exception?: {description?: string}};
    }>("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration,
      arguments: args.map((value) => ({value})),
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    }, timeoutMs)) as {result: {value?: T}; exceptionDetails?: {text?: string; exception?: {description?: string}}};
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "unknown";
      throw new Error(`CDP_EVALUATION_FAILED: ${description}`);
    }
    return result.result.value as T;
  }

  on(method: string, handler: (params: unknown) => void): () => void {
    const list = this.handlers.get(method) ?? [];
    list.push(handler);
    this.handlers.set(method, list);
    return () => {
      const current = this.handlers.get(method) ?? [];
      this.handlers.set(method, current.filter((item) => item !== handler));
    };
  }

  close(): void {
    if (this.closed) {
      this.socket.close();
      return;
    }
    this.closed = true;
    this.rejectPending();
    this.socket.close();
  }
}

export const FILTERBLADE_ORIGIN = "https://www.filterblade.xyz";

export function isFilterBladeUrl(url: string): boolean {
  try {
    return new URL(url).origin === FILTERBLADE_ORIGIN;
  } catch {
    return false;
  }
}

export type PageTarget = {targetId: string; url: string; webSocketDebuggerUrl: string};

export async function listPageTargets(endpoint: string): Promise<PageTarget[]> {
  const response = await fetch(`${endpoint.replace(/\/$/, "")}/json/list`);
  if (!response.ok) throw new Error(`CDP_UNREACHABLE: ${response.status}`);
  const raw = (await response.json()) as Array<{id?: string; type?: string; url?: string; webSocketDebuggerUrl?: string}>;
  return raw
    .filter((target) => target.type === "page" && target.id && target.url && target.webSocketDebuggerUrl)
    .map((target) => ({
      targetId: target.id as string,
      url: target.url as string,
      webSocketDebuggerUrl: target.webSocketDebuggerUrl as string,
    }));
}

export async function selectPageTarget(endpoint: string, urlPrefix: string): Promise<PageTarget> {
  const targets = await listPageTargets(endpoint);
  const target = targets.find((candidate) => candidate.url.startsWith(urlPrefix));
  if (!target) throw new Error(`TARGET_NOT_FOUND: no page starting with ${urlPrefix}`);
  return target;
}

export async function selectFilterBladeTarget(endpoint: string): Promise<PageTarget> {
  const targets = await listPageTargets(endpoint);
  const target = targets.find((candidate) => isFilterBladeUrl(candidate.url));
  if (!target) throw new Error("TARGET_NOT_FOUND: no FilterBlade page");
  return target;
}

export async function waitForAppPage(cdp: CdpConnection, urlPrefix: string, timeoutMs = 15_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const state = await cdp.evaluate<{href: string; ready: boolean; hasApp: boolean}>(
        "({href: location.href, ready: document.readyState === 'complete', hasApp: typeof gFilterBlade !== 'undefined' && gFilterBlade.isLoaded === true})",
      );
      const sameOrigin = (() => {
        try {
          return new URL(state.href).origin === new URL(urlPrefix).origin;
        } catch {
          return false;
        }
      })();
      if (sameOrigin && state.ready && state.hasApp) return;
    } catch {
      // navigation is still in flight
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`PAGE_NOT_READY: ${urlPrefix}`);
}

export async function listFilterBladeTargets(endpoint: string): Promise<PageTarget[]> {
  return (await listPageTargets(endpoint)).filter((target) => isFilterBladeUrl(target.url));
}
