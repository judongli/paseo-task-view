// The SDK exposes parentage to tools and role labels through the directory.
export function secretaryContext(paseo = {}) {
  const agent = { id: "task-secretary", background: true, parentAgentId: null };
  const current = { ...agent, labels: { "paseo.role": "secretary" }, status: "running" };
  return {
    agent,
    signal: new AbortController().signal,
    paseo: {
      ...paseo,
      agents: {
        ...paseo.agents,
        list: async options => options?.filter?.labels?.["paseo.role"] === "secretary"
          ? { entries: [{ agent: current }] }
          : paseo.agents.list(options),
      },
    },
  };
}
