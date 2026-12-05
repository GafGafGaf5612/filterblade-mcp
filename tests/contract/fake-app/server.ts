import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export type FakeApp = {
  url: string;
  requests: string[];
  close: () => Promise<void>;
};

export async function startFakeApp(): Promise<FakeApp> {
  const html = await fs.readFile(path.join(here, "index.html"), "utf8");
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url ?? "/");
    response.writeHead(200, {"content-type": "text/html; charset=utf-8"});
    response.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address == null || typeof address === "string") throw new Error("FAKE_APP_LISTEN_FAILED");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    requests,
    close: async () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}
