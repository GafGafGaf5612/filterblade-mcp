import type {CdpConnection} from "./cdp.js";

export type DialogLogEntry = {
  event: "dialog";
  type: string;
  text: string;
  ts: string;
};

export function installDialogGuard(
  cdp: CdpConnection,
  isAgentCallActive: () => boolean,
  log: (entry: DialogLogEntry) => void,
): () => void {
  void cdp.send("Page.enable").catch(() => undefined);
  return cdp.on("Page.javascriptDialogOpening", (params) => {
    const data = params as {type?: string; message?: string};
    if (!isAgentCallActive()) return;
    log({
      event: "dialog",
      type: data.type ?? "unknown",
      text: data.message ?? "",
      ts: new Date().toISOString(),
    });
    void cdp.send("Page.handleJavaScriptDialog", {accept: false}).catch(() => undefined);
  });
}
