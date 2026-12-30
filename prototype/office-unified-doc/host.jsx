// Minimal Paseo host: only the RPC bridge. The board and media components run unchanged.
export const defineRpc = (rpc) => rpc;
export const useRpc = (rpc) => (input) =>
  fetch("/rpc/" + rpc.name, { method: "POST", body: JSON.stringify(input) }).then((r) => (r.ok ? r.json() : Promise.reject(new Error("rpc"))));
