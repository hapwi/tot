export type AgentTerminalSummary = {
  terminalId: string;
  threadId: string;
  name: string;
  cwd: string;
  status: string;
  exitCode: number | null;
};

export type AgentTerminalState = {
  terminals: AgentTerminalSummary[];
  canStop: boolean;
};
